import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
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

function feishuFileUrl(reference) {
  const url = URL.parse(reference);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/^(?:[a-z0-9-]+\.)?feishu\.cn$/i.test(url.hostname) ||
    !/^\/file\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
  )
    return;
  return url.href;
}

function decodeImage(reference, directory, inline) {
  let bytes;
  const token = /^autobot-embedded-(\d+)$/.exec(reference);
  if (token) {
    const data = inline[Number(token[1])];
    if (!data) throw new Error('图片数据缺失');
    bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  } else {
    let path;
    try {
      path = decodeURIComponent(reference);
    } catch {
      throw new Error('相对图片路径包含无效的 URL 编码');
    }
    if (/[:?#\\]/.test(path) || isAbsolute(path))
      throw new Error('图片须内嵌或使用 HTML 同目录下的相对路径');
    let target;
    try {
      target = realpathSync(resolve(directory, path));
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('找不到本地图片文件');
      if (error.code === 'EACCES' || error.code === 'EPERM')
        throw new Error('无法读取本地图片文件');
      throw error;
    }
    const local = relative(directory, target);
    if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local))
      throw new Error('图片路径超出 HTML 所在目录');
    bytes = readLocal(target, maxImage);
  }
  return { bytes, type: imageType(bytes) };
}

function imageType(bytes) {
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
  if (!type || bytes.length > maxImage) throw new Error('图片格式无效或超过 10 MB');
  return type;
}

export async function runHtml(values, { callBrowser = browser, fill = runDraft } = {}) {
  const preview = values.preview || process.env.AUTOBOT_FLOW_MODE === 'preview';
  if (!preview && process.env.AUTOBOT_FLOW_INTERACTIVE !== '1')
    throw new Error('请从 Autobot 手动运行 HTML 草稿流程');
  const htmlPath = values.html || chooseHtml();
  if (!isAbsolute(htmlPath) || !/\.html?$/i.test(extname(htmlPath)))
    throw new Error('请指定 HTML 文件的绝对路径');
  const author = values.author?.trim() ?? '';
  const admin = URL.parse(values.url ?? '');
  if (
    admin?.origin !== 'https://oa.feishu.cn' ||
    admin.username ||
    admin.password ||
    !/^\/subscriptions\/admin\/account-admin\/\d+\/article-card\/?$/.test(admin.pathname)
  )
    throw new Error('请填写有效的飞书订阅号「新建内容」后台地址');

  const inline = [];
  const input = readLocal(htmlPath, 30_000_000);
  let source;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    throw new Error('HTML 文件不是有效的 UTF-8，请另存为 UTF-8 后重试');
  }
  source = source.replace(embedded, (data) => `autobot-embedded-${inline.push(data) - 1}`);
  if (Buffer.byteLength(source) > 500_000)
    throw new Error('HTML 正文和样式超过 500 KB，请拆分文章');
  const design = inspect(source, callBrowser);
  const title = values.title?.trim() || design.title || basename(htmlPath, extname(htmlPath));
  const directoryOfHtml = dirname(realpathSync(htmlPath));
  const images = design.assets.map((reference, index) => {
    try {
      const remoteUrl = feishuFileUrl(reference);
      if (remoteUrl) return { remoteUrl };
      const { bytes, type } = decodeImage(reference, directoryOfHtml, inline);
      return {
        base64: bytes.toString('base64'),
        mime: 'image/' + type[0],
        name: `image-${index + 1}.${type[1]}`,
      };
    } catch (error) {
      const reason = error.path ? '本地图片不可读取' : error.message;
      throw new Error(`第 ${index + 1} 个图片资源（含背景图）：${reason}`);
    }
  });
  if (preview)
    return {
      title,
      author,
      status: '只读预览',
      images: design.imageCount,
      imageAssets: images.length,
      warnings: design.warnings ?? [],
      linkedImages: images.filter((image) => image.remoteUrl).length,
    };

  const result = await fill(
    {
      url: admin.href,
      author,
      articleData: { title, html: design.html, markdown: title, images },
    },
    {
      designedBody: snapshotDesign.toString(),
      fillOnly: true,
    },
  );
  return {
    ...result,
    imageAssets: images.length,
    warnings: [...(design.warnings ?? []), ...(result.warnings ?? [])],
  };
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
