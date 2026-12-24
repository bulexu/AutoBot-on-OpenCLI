import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { browser, runDraft } from './subscription-draft.mjs';
import { prepareDesign, snapshotDesign } from './subscription-html-format.mjs';

const maxImage = 10_000_000;
const embedded = /data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\r\n]+/gi;

function readLocal(path, limit) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('本地文件不可读取或超过大小限制');
  return readFileSync(path);
}

function chooseHtml() {
  if (process.env.AUTOBOT_FLOW_INTERACTIVE !== '1' || process.platform !== 'darwin')
    throw new Error('请填写本地 HTML 文件的绝对路径');
  try {
    return execFileSync(
      '/usr/bin/osascript',
      [
        '-e',
        'POSIX path of (choose file with prompt "选择设计好的 HTML 文件" of type {"html", "htm"})',
      ],
      { encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  } catch {
    throw new Error('未选取 HTML 文件');
  }
}

function inspect(source, callBrowser) {
  const session = `subscription-html-input-${process.pid}`;
  const { page } = callBrowser(session, 'tab', 'new');
  if (typeof page !== 'string') throw new Error('OpenCLI 未返回预览标签页');
  const evaluate = (code) => callBrowser(session, 'eval', code, '--tab', page);
  try {
    if (!evaluate(`location.href === 'about:blank'`)) throw new Error('预览标签页不是空白页');
    evaluate('window.__autobotHtml = ""');
    for (let offset = 0; offset < source.length; offset += 4000) {
      evaluate(
        `void (window.__autobotHtml += ${JSON.stringify(source.slice(offset, offset + 4000))})`,
      );
    }
    return evaluate(`(${prepareDesign})(window.__autobotHtml)`);
  } finally {
    callBrowser(session, 'tab', 'close', page);
  }
}

function decodeImage(reference, directory, inline, index) {
  let bytes;
  const token = /^autobot-embedded-(\d+)$/.exec(reference);
  if (token) {
    const data = inline[Number(token[1])];
    if (!data) throw new Error('图片数据缺失');
    bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  } else {
    const path = decodeURIComponent(reference);
    if (/[:?#\\]/.test(path) || isAbsolute(path))
      throw new Error('图片须内嵌或使用 HTML 同目录下的相对路径');
    const target = realpathSync(resolve(directory, path));
    const local = relative(directory, target);
    if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local))
      throw new Error('图片路径超出 HTML 所在目录');
    bytes = readLocal(target, maxImage);
  }
  const magic = bytes.subarray(0, 12).toString('hex');
  const type = magic.startsWith('89504e470d0a1a0a')
    ? ['png', 'png']
    : magic.startsWith('ffd8ff')
      ? ['jpeg', 'jpg']
      : /^474946383[79]61/.test(magic)
        ? ['gif', 'gif']
        : /^52494646.{8}57454250/.test(magic)
          ? ['webp', 'webp']
          : null;
  if (!type || bytes.length > maxImage)
    throw new Error(`第 ${index + 1} 个图片资源格式无效或超过 10 MB`);
  return {
    base64: bytes.toString('base64'),
    mime: 'image/' + type[0],
    name: `image-${index + 1}.${type[1]}`,
  };
}

export async function runHtml(values, { callBrowser = browser, save = runDraft } = {}) {
  const preview = values.preview || process.env.AUTOBOT_FLOW_MODE === 'preview';
  if (!preview && process.env.AUTOBOT_FLOW_INTERACTIVE !== '1')
    throw new Error('请从 Autobot 手动运行 HTML 草稿流程');
  const htmlPath = values.html || chooseHtml();
  if (!isAbsolute(htmlPath) || !/\.html?$/i.test(extname(htmlPath)))
    throw new Error('请指定 HTML 文件的绝对路径');
  const author = values.author?.trim();
  if (!author) throw new Error('请填写作者');
  const admin = URL.parse(values.url ?? '');
  if (
    admin?.origin !== 'https://oa.feishu.cn' ||
    admin.username ||
    admin.password ||
    !/^\/subscriptions\/admin\/account-admin\/\d+\/article-card\/?$/.test(admin.pathname)
  )
    throw new Error('请填写有效的飞书订阅号「新建内容」后台地址');

  const inline = [];
  const source = new TextDecoder('utf-8', { fatal: true })
    .decode(readLocal(htmlPath, 30_000_000))
    .replace(embedded, (data) => `autobot-embedded-${inline.push(data) - 1}`);
  const design = inspect(source, callBrowser);
  const title = values.title?.trim() || design.title || basename(htmlPath, extname(htmlPath));
  const images = design.assets.map((reference, index) =>
    decodeImage(reference, dirname(realpathSync(htmlPath)), inline, index),
  );
  let cover;
  if (values.cover) {
    if (!isAbsolute(values.cover) || !/\.(?:png|jpe?g)$/i.test(values.cover))
      throw new Error('封面须为 PNG 或 JPG 文件的绝对路径');
    cover = readLocal(values.cover, maxImage);
    if (!cover.length) throw new Error('封面文件为空');
  }
  const first = images[Number(design.cover)];
  if (!cover && !first) throw new Error('正文无图片，请提供封面');
  if (preview)
    return {
      title,
      author,
      status: '只读预览',
      images: design.imageCount,
      imageAssets: images.length,
    };

  const profile = process.env.AUTOBOT_FLOW_STATE;
  if (!profile) throw new Error('缺少 Autobot 流程状态目录');
  const directory = join(profile, 'subscription-html-drafts');
  mkdirSync(directory, { recursive: true });
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        admin.pathname.replace(/\/$/, ''),
        title,
        author,
        design.html,
        images,
        cover?.toString('base64'),
      ]),
    )
    .digest('hex');
  const receiptPath = join(directory, fingerprint + '.json');
  try {
    closeSync(openSync(receiptPath, 'wx'));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = readFileSync(receiptPath, 'utf8');
    if (!existing) throw new Error('同一稿件正在处理或上次保存结果待核对，请检查飞书草稿列表');
    const receipt = JSON.parse(existing);
    callBrowser(`subscription-html-saved-${process.pid}`, 'open', receipt.draftUrl);
    return { ...receipt, status: '已打开已有草稿' };
  }

  let saveAttempted = false;
  try {
    const result = await save(
      {
        url: admin.href,
        author,
        articleData: { title, html: design.html, markdown: title, images },
        coverData: cover ?? Buffer.from(first.base64, 'base64'),
        coverMime: cover ? (/\.png$/i.test(values.cover) ? 'image/png' : 'image/jpeg') : first.mime,
        normalizeCover: true,
        coverActions: { sourceLabel: '从本地上传', nextLabel: '下一步', confirmLabel: '确定' },
      },
      {
        designedBody: snapshotDesign.toString(),
        beforeSave: () => {
          saveAttempted = true;
        },
      },
    );
    writeFileSync(receiptPath, JSON.stringify(result));
    return { ...result, imageAssets: images.length };
  } catch (error) {
    if (!saveAttempted) rmSync(receiptPath);
    throw error;
  }
}

if (
  process.argv[1] &&
  process.argv[1] !== '-' &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    const { values } = parseArgs({
      options: {
        html: { type: 'string' },
        url: { type: 'string' },
        author: { type: 'string' },
        title: { type: 'string' },
        cover: { type: 'string' },
        preview: { type: 'boolean' },
      },
    });
    console.log(JSON.stringify({ ok: true, data: await runHtml(values) }));
  } catch (error) {
    console.log(
      JSON.stringify({
        ok: false,
        error: {
          code: 'SUBSCRIPTION_HTML_FAILED',
          message:
            error.code && error.path ? '本地文件不可读取，请检查文件路径及图片资源' : error.message,
        },
      }),
    );
    process.exitCode = 1;
  }
}
