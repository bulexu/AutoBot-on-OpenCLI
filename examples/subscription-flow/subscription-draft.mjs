import { countCall, useWorkerCallStats } from '../../src/runtime/call-stats.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { setTimeout } from 'node:timers/promises';

import MarkdownIt from 'markdown-it';
import { copyDocument } from './subscription-doc-copy.mjs';

useWorkerCallStats();

const markdownParser = new MarkdownIt();
const opencli = createRequire(import.meta.url).resolve('@jackwener/opencli');

export function browser(session, ...args) {
  const { SUBSCRIPTION_APP_ID: _appId, SUBSCRIPTION_APP_SECRET: _appSecret, ...env } = process.env;
  delete env.AUTOBOT_LLM_AK;
  delete env.AUTOBOT_IMAGE_AK;
  let output;
  try {
    countCall('opencli');
    output = execFileSync(
      process.execPath,
      [
        ...JSON.parse(process.env.AUTOBOT_OPENCLI_PREFIX ?? '[]'),
        process.env.AUTOBOT_OPENCLI_ENTRY ?? opencli,
        'browser',
        '--session',
        session,
        ...args,
      ],
      {
        env,
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  } catch (error) {
    if (!error.stdout)
      throw new Error(
        `OpenCLI ${args[0]} 执行失败（${error.status ?? error.code ?? error.signal ?? '无返回'}）`,
      );
    output = error.stdout;
  }
  const response = JSON.parse(output);
  if (!response.ok) throw new Error(`OpenCLI ${args[0]} 失败：${response.error?.message}`);
  return response.data;
}

export async function waitFor(read, message) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const result = read();
    if (result) return result;
    await setTimeout(400);
  }
  throw new Error(message);
}

export async function runDraft(values, { beforeSave, designedBody, fillOnly = false } = {}) {
  const url = URL.parse(values.url ?? '');
  const account = url?.pathname.match(
    /^\/subscriptions\/admin\/account-admin\/(\d+)\/article-card\/?$/,
  )?.[1];
  if (!account || url.origin !== 'https://oa.feishu.cn' || url.username || url.password) {
    throw new Error('--url 必须是飞书订阅号的「新建内容」后台地址');
  }
  if ((!values.article && !values.articleData) || (!fillOnly && !values.author?.trim())) {
    throw new Error('请指定 --article <缓存 JSON> 和 --author <作者>');
  }
  const {
    title,
    markdown,
    html,
    images = [],
    sourceUrl,
  } = values.articleData ?? JSON.parse(readFileSync(values.article, 'utf8'));
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    typeof markdown !== 'string' ||
    !markdown.trim()
  ) {
    throw new Error('缓存 JSON 必须包含非空的 title 和 markdown');
  }
  const draftId = values['draft-id'];
  if (draftId && !/^\d+$/.test(draftId)) throw new Error('--draft-id 必须是数字');
  if (!fillOnly && !values.cover && !values.coverData && !draftId)
    throw new Error('飞书要求封面，请指定 --cover <PNG 或 JPG 文件>');
  const extension = extname(values.cover ?? '').toLowerCase();
  if (values.cover && !['.png', '.jpg', '.jpeg'].includes(extension))
    throw new Error('封面须为 PNG 或 JPG 文件');
  const cover = values.cover ? readFileSync(values.cover) : values.coverData;
  if (cover && (!cover.length || cover.length > 10_000_000))
    throw new Error('封面大小须在 10 MB 以内');
  const mime =
    values.coverMime ?? (values.coverData || extension === '.png' ? 'image/png' : 'image/jpeg');
  const author = values.author?.trim() ?? '';
  if (values.preview) {
    return { title, author, url: url.href, status: '只读预览', images: images.length };
  }
  const admin = `subscription-admin-${process.pid}`;
  const editor = `subscription-editor-${process.pid}`;
  const evaluate = (session, source, tab) =>
    browser(session, 'eval', source, ...(tab ? ['--tab', tab] : []));
  const capture = (session, filename, tab) => {
    if (!values.screenshots) return;
    mkdirSync(values.screenshots, { recursive: true });
    browser(
      session,
      'screenshot',
      resolve(values.screenshots, filename),
      ...(tab ? ['--tab', tab] : []),
    );
  };
  const tabs = () => browser(admin, 'chrome', 'call', 'tabs.query', '[{}]');
  const editorPath = `/subscriptions/account-admin/${account}/create-article`;
  const isEditor = (address) => {
    const candidate = URL.parse(address ?? '');
    return (
      candidate?.origin === url.origin &&
      candidate.pathname === editorPath &&
      candidate.searchParams.get('type') === '1'
    );
  };

  let richHtml = html ?? markdownParser.render(markdown);
  let richImages = images;
  let contentSource = html && !sourceUrl ? 'attachment-rich-text' : 'markdown';
  if (sourceUrl) {
    try {
      const direct = await copyDocument(
        browser,
        `subscription-source-${process.pid}`,
        sourceUrl,
        richHtml,
      );
      richHtml = direct.html;
      richImages = direct.images;
      contentSource = 'document-copy';
    } catch (error) {
      console.error(`飞书原文复制降级为 Markdown：${error.message}`);
    }
  }

  let editorTabId;
  if (draftId) {
    const target = new URL(editorPath, url.origin);
    target.search = new URLSearchParams({
      role: url.searchParams.get('role') ?? '1',
      type: '1',
      folderId: draftId,
    });
    browser(editor, 'open', target.href);
  } else {
    browser(admin, 'open', url.href);
    await waitFor(
      () =>
        evaluate(
          admin,
          `(() => {
      if (location.pathname === '/subscriptions/admin/no-auth')
        throw new Error('飞书后台已跳转到 no-auth：请在 OpenCLI 浏览器扩展连接的 Chrome 中登录具备订阅号管理权限的账号，并确认流程的订阅号后台地址正确。');
      const cards = [...document.querySelectorAll('[class*="articleCard--"]')]
        .filter(card => [...card.querySelectorAll('[class*="title--"]')]
          .some(label => label.textContent.trim() === '图文'));
      if (cards.length !== 1 || location.origin + location.pathname !== ${JSON.stringify(url.origin + url.pathname.replace(/\/$/, ''))}) return false;
      cards[0].setAttribute('data-autobot-draft-card', '');
      return true;
    })()`,
        ),
      '未找到唯一的图文卡片，请检查 Chrome 中的飞书登录状态和后台权限',
    );
    const existingTabs = new Set(tabs().map((tab) => tab.id));
    capture(admin, '01-图文入口.png');
    browser(admin, 'click', '[data-autobot-draft-card]');
    const opened = await waitFor(() => {
      const matches = tabs().filter((tab) => !existingTabs.has(tab.id) && isEditor(tab.url));
      if (matches.length > 1) throw new Error('打开了多个图文编辑页');
      return matches[0];
    }, '图文卡片未打开编辑页');
    const active = browser(
      admin,
      'chrome',
      'call',
      'tabs.query',
      '[{"active":true,"lastFocusedWindow":true}]',
    );
    if (active.length !== 1 || active[0].id !== opened.id)
      throw new Error('新编辑页不在当前前台，请重新运行');
    editorTabId = opened.id;
    if (!isEditor(browser(editor, 'bind').url)) throw new Error('OpenCLI 未绑定到新建图文页');
  }

  await waitFor(
    () =>
      evaluate(
        editor,
        'Boolean(document.querySelector(\'iframe[id^="ueditor_"]\')?.contentDocument?.body?.isContentEditable)',
      ),
    '图文正文编辑器未就绪',
  );
  const titleSelector = 'input[placeholder="请在这里输入标题"]';
  const authorSelector = 'input[placeholder="请输入作者"]';
  if (
    draftId &&
    !evaluate(
      editor,
      `new URL(location.href).searchParams.get('folderId') === ${JSON.stringify(draftId)} && document.querySelector(${JSON.stringify(titleSelector)})?.value === ${JSON.stringify(title)}`,
    )
  )
    throw new Error('当前草稿 ID 或标题与缓存不一致');

  for (const [selector, text] of [
    [titleSelector, title],
    [authorSelector, author],
  ]) {
    if (fillOnly && selector === authorSelector && !text) continue;
    if (!browser(editor, 'fill', selector, text).verified)
      throw new Error('标题或作者输入校验失败');
  }
  const sendToEditor = (value) => {
    evaluate(editor, 'window.__autobotDraftInput = ""');
    // Windows counts escaped arguments toward its process command-line limit.
    const chunkSize = process.platform === 'win32' ? 4_000 : 24_000;
    for (let offset = 0; offset < value.length; offset += chunkSize) {
      evaluate(
        editor,
        `void (window.__autobotDraftInput += ${JSON.stringify(value.slice(offset, offset + chunkSize))})`,
      );
    }
  };
  const bodySelector = 'iframe[id^="ueditor_"]';
  function chooseFile(selector, file, normalize = false) {
    sendToEditor(file.base64);
    evaluate(
      editor,
      `(async () => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error('找不到图片上传控件');
      const bytes = Uint8Array.from(atob(window.__autobotDraftInput), char => char.charCodeAt(0));
      delete window.__autobotDraftInput;
      const files = new DataTransfer();
      let blob = new Blob([bytes], {type:${JSON.stringify(file.mime)}});
      if (${normalize}) {
        const image = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        canvas.getContext('2d').drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        image.close();
        blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        if (!blob || blob.size > 10000000) throw new Error('无法生成符合要求的 16:9 封面');
      }
      files.items.add(new File([blob], ${JSON.stringify(file.name)}, {type:blob.type}));
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    })()`,
    );
  }

  const focusBody = `Object.values(window.UE?.instants ?? {}).find(item => item.body === document.querySelector(${JSON.stringify(bodySelector)})?.contentDocument?.body)`;
  if (designedBody) {
    sendToEditor(richHtml);
    const changed = evaluate(
      editor,
      `(() => {
        const source = window.__autobotDraftInput;
        delete window.__autobotDraftInput;
        const instance = ${focusBody};
        const snapshot = ${designedBody};
        const template = document.createElement('template');
        const read = html => {
          template.innerHTML = html;
          return snapshot(template.content);
        };
        const before = read(source);
        const input = UE.htmlparser(source);
        instance.filterInputRule(input);
        const output = UE.htmlparser(input.toHtml());
        instance.filterOutputRule(output);
        const after = read(output.toHtml());
        return Object.keys(before).filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
      })()`,
    );
    if (!Array.isArray(changed)) throw new Error('编辑器未返回排版预检结果，草稿未保存');
    if (changed.length) {
      const labels = {
        text: '正文文本',
        images: '图片',
        elements: '结构或内联样式',
        wrapping: '图文环绕',
      };
      throw new Error(
        `飞书编辑器过滤时改变了${changed.map((key) => labels[key] ?? key).join('、')}，草稿未保存`,
      );
    }
  }
  function replaceDesignImage(index, uploaded) {
    const safe = new URL(uploaded).href
      .replaceAll("'", '%27')
      .replaceAll('"', '%22')
      .replaceAll('&', '&amp;');
    richHtml = richHtml.replaceAll(
      new RegExp(`https://autobot\\.invalid/article-image/${index}(?!\\d)`, 'g'),
      safe,
    );
  }

  for (const [index, image] of richImages.entries()) {
    if (designedBody && image.remoteUrl) {
      replaceDesignImage(index, image.remoteUrl);
      continue;
    }
    // Use the editor's file-input handler and wait for it to replace the local preview with a hosted asset.
    evaluate(
      editor,
      `(() => {
      const instance = ${focusBody};
      instance.setContent('<p><br></p>');
      instance.focus(true);
    })()`,
    );
    chooseFile('input[type="file"][id$="-file"]', image);
    const uploaded = await waitFor(
      () =>
        evaluate(
          editor,
          `(() => {
      const instance = ${focusBody};
      const img = instance?.body.querySelector('img');
      return img?.src?.startsWith('https://') ? img.src : null;
    })()`,
        ),
      `正文第 ${index + 1} 张图片上传未完成`,
    );
    if (designedBody) {
      replaceDesignImage(index, uploaded);
      continue;
    }
    richHtml = richHtml.replaceAll(
      `https://autobot.invalid/article-image/${index}"`,
      `${uploaded.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`,
    );
  }

  if (values.footer?.length) {
    const escape = (text) =>
      text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    richHtml += '<hr>' + values.footer.map((line) => `<p>${escape(line)}</p>`).join('');
  }
  sendToEditor(richHtml);
  const body = evaluate(
    editor,
    `(() => {
    const instance = ${focusBody};
    const template = document.createElement('template');
    template.innerHTML = window.__autobotDraftInput;
    delete window.__autobotDraftInput;
    if (!${Boolean(designedBody)}) {
    const allowed = new Set('p br div span h1 h2 h3 h4 h5 h6 ul ol li strong b em i u s del sup sub table thead tbody tfoot tr th td blockquote pre code hr a img'.toUpperCase().split(' '));
    for (const el of template.content.querySelectorAll('*')) {
      if (!allowed.has(el.tagName)) {
        el.remove();
        continue;
      }
      for (const name of el.getAttributeNames()) {
        const href = el.tagName === 'A' && name === 'href';
        const src = el.tagName === 'IMG' && name === 'src';
        if (href || src) {
          const url = URL.parse(el.getAttribute(name));
          if (!url || !['https:', 'http:'].includes(url.protocol) || url.hostname === 'autobot.invalid') el.removeAttribute(name);
        } else if (!(name === 'alt' && el.tagName === 'IMG') && !(['TD','TH'].includes(el.tagName) && ['rowspan','colspan'].includes(name)) && !(el.tagName === 'OL' && name === 'start')) {
          el.removeAttribute(name);
        }
      }
    }
    }
    const snapshot = ${designedBody ?? 'null'};
    const expectedDesign = snapshot?.(template.content);
    const expected = template.content.querySelectorAll('img[src]').length;
    instance.setContent(template.innerHTML);
    instance.fireEvent('contentchange');
    const actual = instance.body.querySelectorAll('img[src]').length;
    if (actual !== expected || actual < ${designedBody ? 0 : richImages.length} || !(instance.body.textContent.trim() || actual)) return null;
    if (snapshot) {
      const current = snapshot(instance.body);
      if (JSON.stringify(current) !== JSON.stringify(expectedDesign)) return null;
      return current;
    }
    return {
      text: instance.body.innerText.replace(/\\s+/g, ' ').trim(),
      images: [...instance.body.querySelectorAll('img[src]')].map(img => img.src),
      structure: [...instance.body.querySelectorAll('h1,h2,h3,h4,h5,h6,li,strong,b,em,i,table,a[href]')].map(el => el.tagName),
    };
  })()`,
  );
  if (!body) throw new Error('编辑器未完整保留正文、排版或图片，草稿未保存');

  let imageWarning;
  if (designedBody) {
    const loaded = await evaluate(
      editor,
      `(async () => {
      const body = (${focusBody}).body;
      const urls = [...body.querySelectorAll('[style]')].flatMap(element =>
        [...element.style.backgroundImage.matchAll(/url\\("([^"]+)"\\)/g)].map(match => match[1]));
      const backgrounds = [...new Set(urls)].map(src => {
        const image = new body.ownerDocument.defaultView.Image();
        image.src = src;
        return image;
      });
      return Promise.race([
        Promise.all([...body.querySelectorAll('img'), ...backgrounds].map(img => img.decode())).then(() => true, () => false),
        new Promise(resolve => setTimeout(() => resolve(false), 8000)),
      ]);
    })()`,
    );
    if (!loaded) {
      if (fillOnly && richImages.some((image) => image.remoteUrl)) {
        imageWarning =
          '部分图片未显示。飞书文件分享链接可能返回网页，请将原图下载后改为本地相对路径或内嵌图片。';
      } else {
        throw new Error('正文或背景图片未全部加载');
      }
    }
  }
  if (fillOnly) {
    evaluate(editor, 'window.scrollTo(0, 0)');
    return {
      title,
      author,
      editorUrl: evaluate(editor, 'location.href'),
      status: imageWarning ? '已填入编辑器，部分图片未加载' : '已填入编辑器',
      images: body.images.length,
      warnings: imageWarning ? [imageWarning] : [],
    };
  }

  function clickButton(label, selector = 'button') {
    const found = evaluate(
      editor,
      `(() => {
      const matches = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .filter(el => el.innerText.trim() === ${JSON.stringify(label)} && !el.disabled && el.getClientRects().length);
      if (matches.length !== 1) return false;
      matches[0].click();
      return true;
    })()`,
    );
    return found;
  }

  if (cover && !draftId) {
    const { sourceLabel, nextLabel, confirmLabel } =
      values.coverActions ??
      JSON.parse(
        readFileSync(new URL('../examples/subscription-process.json', import.meta.url), 'utf8'),
      ).workflow.steps[0].config.cover;
    browser(editor, 'click', '[class*="coverArea--"] [class*="empty--"]');
    const fileSelector = '[role="dialog"] input[type="file"][accept=".png, .jpg, .jpeg"]';
    await waitFor(
      () =>
        evaluate(
          editor,
          `(() => {
        const dialog = [...document.querySelectorAll('[role="dialog"]')]
          .find(element => element.getClientRects().length);
        if (!dialog) return false;
        const local = [...dialog.querySelectorAll('label,[role="radio"]')]
          .find(element => element.innerText.trim() === ${JSON.stringify(sourceLabel)});
        if (local) {
          const radio = local.querySelector('input[type="radio"],[role="radio"]') ?? local;
          if (!radio.checked && radio.getAttribute('aria-checked') !== 'true') local.click();
          return true;
        }
        return Boolean(dialog.querySelector('input[type="file"]'));
      })()`,
        ),
      `封面弹窗未显示「${sourceLabel}」`,
    );
    await waitFor(
      () => evaluate(editor, `Boolean(document.querySelector(${JSON.stringify(fileSelector)}))`),
      '未找到封面上传控件',
    );
    chooseFile(
      fileSelector,
      {
        base64: cover.toString('base64'),
        name: values.cover
          ? basename(values.cover)
          : values.normalizeCover
            ? 'cover.jpg'
            : 'placeholder.png',
        mime,
      },
      values.normalizeCover,
    );
    await waitFor(
      () => clickButton(nextLabel, '[role="dialog"] button'),
      '封面上传后未出现可用的「下一步」按钮',
    );
    await waitFor(
      () => clickButton(confirmLabel, '[role="dialog"] button'),
      '未出现封面裁剪确认按钮',
    );
  }

  await waitFor(
    () =>
      evaluate(
        editor,
        `Boolean(document.querySelector('[class*="coverArea--"] [class*="showCover--"]')) && !document.querySelector('[role="dialog"]')`,
      ),
    '封面上传未完成',
  );

  evaluate(editor, 'window.scrollTo(0, 0)');
  capture(editor, '02-保存前.png');
  await beforeSave?.();
  if (!clickButton('保存')) throw new Error('未找到唯一可用的「保存」按钮');
  if (draftId) await setTimeout(2500);
  const saved = await waitFor(
    () =>
      evaluate(
        editor,
        `(() => {
      const id = new URL(location.href).searchParams.get('folderId');
      return id ? { draftId: id, draftUrl: location.href } : null;
    })()`,
      ),
    '已点击保存，但未获得新草稿 ID。请先核对未发送列表再重试',
  );
  if (!isEditor(saved.draftUrl) || !/^\d+$/.test(saved.draftId))
    throw new Error('保存后返回的草稿地址无效');
  // The editing tab may still have an unsaved-changes guard during save.
  // Read back through a separate tab without navigating away from the editor.
  const verifier = designedBody ? editor : `subscription-verify-${process.pid}`;
  const openVerificationTab = (address) => {
    const result = browser(verifier, 'tab', 'new', address);
    if (typeof result?.page !== 'string') throw new Error('OpenCLI 未返回验证标签页 ID');
    return result.page;
  };
  const draftTab = openVerificationTab(saved.draftUrl);
  let persisted;
  try {
    persisted = await waitFor(
      () =>
        evaluate(
          verifier,
          `(() => {
    const frame = document.querySelector(${JSON.stringify(bodySelector)});
    const content = frame?.contentDocument?.body;
    if (!content || (!content.innerText.trim() && !(${Boolean(designedBody)} && content.querySelector('img'))) || document.querySelector(${JSON.stringify(titleSelector)})?.value !== ${JSON.stringify(title)}) return null;
    const snapshot = ${designedBody ?? 'null'};
    if (snapshot) {
      if (![...content.querySelectorAll('img')].every(img => img.complete && img.naturalWidth > 0)) return null;
      return snapshot(content);
    }
    return {
      text: content.innerText.replace(/\\s+/g, ' ').trim(),
      images: [...content.querySelectorAll('img[src]')].map(img => img.src),
      structure: [...content.querySelectorAll('h1,h2,h3,h4,h5,h6,li,strong,b,em,i,table,a[href]')].map(el => el.tagName),
    };
  })()`,
          draftTab,
        ),
      '草稿重新打开后未载入正文',
    );
  } finally {
    if (designedBody) {
      try {
        browser(verifier, 'tab', 'close', draftTab);
      } finally {
        browser(
          editor,
          'chrome',
          'call',
          'tabs.update',
          JSON.stringify([editorTabId, { active: true }]),
        );
      }
    }
  }
  if (JSON.stringify(persisted) !== JSON.stringify(body))
    throw new Error('保存后的正文、格式或图片与编辑器内容不一致');
  if (designedBody)
    return { title, author, ...saved, status: '草稿', images: persisted.images.length };
  const manage = new URL(url.href);
  manage.pathname = manage.pathname.replace(/article-card\/?$/, 'article-manage');
  const manageTab = openVerificationTab(manage.href);
  const outcome = await waitFor(
    () =>
      evaluate(
        verifier,
        `(() => {
      const row = [...document.querySelectorAll('tr')].find(row => {
        const cells = row.querySelectorAll('td');
        return cells[0]?.innerText.trim() === ${JSON.stringify(title)} &&
          [...cells].some(cell => cell.innerText.trim() === '草稿');
      });
      return row ? { url: location.href, status: '草稿' } : null;
    })()`,
        manageTab,
      ),
    '已点击保存，但尚未在未发送列表确认草稿。请核对后再重试',
  );
  capture(verifier, '03-草稿列表.png', manageTab);
  return {
    title,
    author,
    ...saved,
    ...outcome,
    images: persisted.images.length,
    formattedElements: persisted.structure.length,
    contentSource,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' },
      preview: { type: 'boolean' },
      'flow-worker': { type: 'boolean' },
      article: { type: 'string' },
      author: { type: 'string' },
      cover: { type: 'string' },
      'draft-id': { type: 'string' },
      screenshots: { type: 'string' },
    },
  });

  runDraft(values)
    .then((result) => {
      const data = values['flow-worker'] ? { ok: true, data: result } : result;
      console.log(JSON.stringify(data, null, 2));
    })
    .catch((error) => {
      if (values['flow-worker']) {
        console.log(
          JSON.stringify({
            ok: false,
            error: { code: 'SUBSCRIPTION_DRAFT_FAILED', message: error.message },
          }),
        );
      } else {
        console.error(error.message);
      }
      process.exitCode = 1;
    });
}
