import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHtml } from '../examples/subscription-flow/subscription-html.mjs';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==',
  'base64',
);
const url = 'https://oa.feishu.cn/subscriptions/admin/account-admin/1/article-card';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'autobot-html-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const html = join(dir, 'article.html');
  writeFileSync(html, '<p>正文</p>');
  return { dir, html, author: '作者', url, preview: true };
}

function mockBrowser(assets, cover = '0') {
  return (_, command, arg) => {
    if (command === 'tab' && arg === 'new') return { page: 'blank' };
    if (command === 'tab' && arg === 'close') return;
    if (arg.includes('location.href')) return true;
    if (arg.startsWith('(function prepareDesign')) {
      return {
        title: '正文',
        html: '<section>正文</section>',
        assets,
        cover,
        imageCount: assets.length,
      };
    }
  };
}

test('HTML preview resolves encoded local paths and embedded images without saving', async (t) => {
  const input = fixture(t);
  writeFileSync(join(input.dir, '正文 插图.png'), png);
  writeFileSync(input.html, `<img src="data:image/png;base64,${png.toString('base64')}">`);
  const result = await runHtml(input, {
    callBrowser: mockBrowser(['autobot-embedded-0', encodeURIComponent('正文 插图.png')]),
    fill: () => assert.fail('preview must not fill'),
  });
  assert.equal(result.imageAssets, 2);
  assert.equal(readdirSync(input.dir).length, 2);
});

test('HTML preview identifies missing, malformed, external and invalid image references', async (t) => {
  const input = fixture(t);
  for (const [asset, reason] of [
    ['missing.png', /找不到本地图片/],
    ['broken%zz.png', /无效的 URL 编码/],
    ['https://example.com/image.png', /须内嵌或使用/],
  ]) {
    await assert.rejects(runHtml(input, { callBrowser: mockBrowser([asset]) }), reason);
  }
  writeFileSync(join(input.dir, 'bad.png'), 'not an image');
  await assert.rejects(
    runHtml(input, { callBrowser: mockBrowser(['bad.png']) }),
    /第 1 个图片资源/,
  );
});

test('HTML preview rejects invalid UTF-8 before opening Chrome', async (t) => {
  const input = fixture(t);
  writeFileSync(input.html, Buffer.from([255, 254, 0]));
  await assert.rejects(
    runHtml(input, { callBrowser: () => assert.fail('invalid HTML must not open Chrome') }),
    /UTF-8/,
  );
});

test('HTML fill passes Feishu links to the editor without a cover or save step', async (t) => {
  const input = fixture(t);
  const remoteUrl = 'https://feishu.cn/file/example';
  const previous = process.env.AUTOBOT_FLOW_INTERACTIVE;
  process.env.AUTOBOT_FLOW_INTERACTIVE = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.AUTOBOT_FLOW_INTERACTIVE;
    else process.env.AUTOBOT_FLOW_INTERACTIVE = previous;
  });
  const result = await runHtml(
    { ...input, preview: false },
    {
      callBrowser: mockBrowser([remoteUrl]),
      fill: (values, options) => {
        assert.deepEqual(values.articleData.images, [{ remoteUrl }]);
        assert.equal(values.coverData, undefined);
        assert.equal(options.fillOnly, true);
        assert.equal(options.beforeSave, undefined);
        return { status: '已填入编辑器' };
      },
    },
  );
  assert.equal(result.status, '已填入编辑器');
  assert.equal(readdirSync(input.dir).length, 1);
});
