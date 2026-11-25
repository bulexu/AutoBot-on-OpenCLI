import { setTimeout } from 'node:timers/promises';

export function documentUrl(value) {
  const url = URL.parse(value ?? '');
  if (
    url?.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !/\.(feishu\.cn|larksuite\.com)$/.test(url.hostname) ||
    !/^\/(wiki|docx)\/[A-Za-z0-9]+\/?$/.test(url.pathname)
  )
    return null;
  return url.origin + url.pathname;
}

const copyVisibleBlocks = `(() => {
  const container = document.querySelector('.page-block-children');
  if (!container) return null;
  const scroller = container.closest('.suite-body');
  const viewport = [scroller, ...document.querySelectorAll('.bear-web-x-container')]
    .find(el => el && getComputedStyle(el).overflowY === 'scroll');
  if (!viewport) return null;
  const offset = viewport.scrollTop - viewport.getBoundingClientRect().top;
  const mounted = [...container.querySelectorAll('[data-block-id][data-block-type]')]
    .filter(block => !container.contains(block.parentElement.closest('[data-block-id][data-block-type]')));
  const placeholders = [...container.querySelectorAll('[class*="virtual-renderUnit-placeholder"]')]
    .map(el => el.getBoundingClientRect());
  const box = viewport.getBoundingClientRect();
  const pending = placeholders.some(rect => Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top) > 40);
  const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const inline = node => {
    if (node.nodeType === 3) return escape(node.data.replaceAll('\u200b', ''));
    if (node.nodeType !== 1 || node.matches('[data-enter],[data-zero-space],svg,button')) return '';
    if (node.tagName === 'BR') return '<br>';
    let text = [...node.childNodes].map(inline).join('');
    const style = node.style;
    if (node.matches('b,strong') || /bold|[6-9]00/.test(style.fontWeight)) text = '<strong>' + text + '</strong>';
    if (node.matches('em,i') || style.fontStyle === 'italic') text = '<em>' + text + '</em>';
    if (node.matches('u') || style.textDecoration.includes('underline')) text = '<u>' + text + '</u>';
    if (node.matches('s,del') || style.textDecoration.includes('line-through')) text = '<s>' + text + '</s>';
    if (node.matches('code')) text = '<code>' + text + '</code>';
    if (node.matches('a[href]') && /^https?:/.test(node.href)) text = '<a href="' + escape(node.href) + '">' + text + '</a>';
    return text;
  };
  const lines = el => [...el.querySelectorAll('.ace-line')].map(inline).join('<br>');
  const render = block => {
    const type = block.dataset.blockType;
    if (type === 'table') {
      const rows = [...block.querySelectorAll('tr[data-index]')];
      if (!rows.length) return '';
      return '<table><tbody>' + rows.map(row => '<tr>' + [...row.cells].map(cell =>
        '<td rowspan="' + cell.rowSpan + '" colspan="' + cell.colSpan + '">' + lines(cell) + '</td>'
      ).join('') + '</tr>').join('') + '</tbody></table>';
    }
    if (type === 'image') {
      const img = block.querySelector('img');
      return img?.complete && img.naturalWidth && /^(https?:|blob:|data:image\\/)/.test(img.currentSrc)
        ? '<p><img src="' + escape(img.currentSrc) + '" alt="' + escape(img.alt) + '"></p>' : '';
    }
    const text = lines(block);
    if (/^heading[1-6]$/.test(type)) return '<h' + type.at(-1) + '>' + text + '</h' + type.at(-1) + '>';
    if (type === 'divider') return '<hr>';
    if (type === 'ordered' || type === 'bullet') return '<li>' + text + '</li>';
    if (type === 'quote') return '<blockquote>' + text + '</blockquote>';
    if (type === 'code') return '<pre><code>' + text + '</code></pre>';
    return text ? '<p>' + text + '</p>' : '';
  };
  return {
    top: viewport.scrollTop, height: viewport.clientHeight, bottom: viewport.scrollHeight - viewport.clientHeight, pending,
    blocks: mounted.map(block => ({
      id: block.dataset.blockId, type: block.dataset.blockType, position: offset + block.getBoundingClientRect().top,
      html: render(block),
    })),
  };
})()`;

function combine(blocks) {
  const parts = [];
  let list;
  for (const block of blocks.sort((a, b) => a.position - b.position)) {
    const kind = block.type === 'ordered' ? 'ol' : block.type === 'bullet' ? 'ul' : null;
    if (list !== kind) {
      if (list) parts.push(`</${list}>`);
      if (kind) parts.push(`<${kind}>`);
      list = kind;
    }
    parts.push(block.html);
  }
  if (list) parts.push(`</${list}>`);
  return parts.join('');
}

export async function copyDocument(browser, session, sourceUrl, baselineHtml) {
  const url = documentUrl(sourceUrl);
  if (!url) throw new Error('缓存没有可用的飞书原文链接');
  browser(session, 'open', url);
  const evaluate = (code) => browser(session, 'eval', code);
  const blocks = new Map();
  let next = 0;
  let previousBottom;
  let coveredThrough = 0;
  let reachedBottom = false;
  for (let page = 0; page < 160; page++) {
    evaluate(`document.querySelector('.bear-web-x-container')?.scrollTo(0, ${next})`);
    let data;
    for (let attempt = 0; attempt < 24; attempt++) {
      await setTimeout(250);
      data = evaluate(copyVisibleBlocks);
      if (
        data?.blocks.length &&
        !data.pending &&
        data.top <= coveredThrough + 4 &&
        Math.abs(data.top - Math.min(data.bottom, next)) < Math.max(25, data.height * 0.2)
      ) {
        const again = evaluate(copyVisibleBlocks);
        if (
          again &&
          !again.pending &&
          again.blocks.length === data.blocks.length &&
          again.blocks.every(
            (block, index) =>
              block.id === data.blocks[index].id && block.html === data.blocks[index].html,
          )
        )
          break;
      }
      if (attempt % 5 === 4)
        evaluate(`document.querySelector('.bear-web-x-container')?.scrollTo(0, ${next})`);
      data = null;
    }
    if (!data) throw new Error(`原文未完全加载或浏览器无访问权限（滚动至 ${Math.round(next)}px）`);
    coveredThrough = Math.max(coveredThrough, data.top + data.height);
    for (const block of data.blocks) {
      if (block.html || !blocks.has(block.id)) blocks.set(block.id, block);
    }
    if (data.bottom - data.top <= 4) {
      if (previousBottom === data.bottom) {
        reachedBottom = true;
        break;
      }
      previousBottom = data.bottom;
    }
    next = Math.min(data.bottom, data.top + Math.max(100, Math.floor(data.height * 0.65)));
  }
  if (!reachedBottom) throw new Error('未遍历到文档末尾');
  const content = [...blocks.values()];
  if (content.some((block) => ['image', 'table'].includes(block.type) && !block.html))
    throw new Error('原文图片或表格尚未加载');
  const html = combine(content);
  // Markdown export includes serialized embed identifiers that are not document text.
  const comparable = baselineHtml.replace(
    /&lt;(sheet|bitable|whiteboard)\b[\s\S]*?&lt;\/\1&gt;/gi,
    '',
  );
  const verified = evaluate(`(() => {
    const plain = html => {
      const template = document.createElement('template');
      template.innerHTML = html;
      return template.content.textContent.normalize('NFKC').toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, '');
    };
    const actual = plain(${JSON.stringify(html)});
    const expected = plain(${JSON.stringify(comparable)});
    if (!actual || !expected) return false;
    const sample = Math.min(30, Math.max(5, Math.floor(expected.length / 10)));
    const offsets = Array.from({ length: 13 }, (_, i) => Math.floor((expected.length - sample) * i / 12));
    return { actual: actual.length, expected: expected.length, matches: offsets.filter(offset => actual.includes(expected.slice(offset, offset + sample))).length, total: offsets.length };
  })()`);
  if (
    !verified ||
    verified.actual < verified.expected * 0.93 ||
    verified.matches < verified.total - 2
  )
    throw new Error(
      `原文与缓存的正文覆盖校验未通过（${verified?.actual ?? 0}/${verified?.expected ?? 0} 字符，${verified?.matches ?? 0}/${verified?.total ?? 0} 个区段）`,
    );
  const sources = [...html.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]);
  const images = [];
  let withAssets = html;
  for (const source of new Set(sources)) {
    const asset = evaluate(`(async () => {
      const url = ${JSON.stringify(source.replaceAll('&amp;', '&'))};
      const response = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('原文图片读取失败');
      const blob = await response.blob();
      if (!blob.size || blob.size > 10000000) throw new Error('原文图片大小不受支持');
      const reader = new FileReader();
      const data = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      window.__autobotSourceImage = data.split(',')[1];
      return { mime: blob.type, length: window.__autobotSourceImage.length };
    })()`);
    const extension = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/bmp': 'bmp',
    }[asset?.mime];
    if (!asset?.length || !extension) throw new Error('原文图片格式无法导入');
    const chunks = [];
    for (let offset = 0; offset < asset.length; offset += 512_000) {
      chunks.push(evaluate(`window.__autobotSourceImage.slice(${offset}, ${offset + 512_000})`));
    }
    evaluate('delete window.__autobotSourceImage');
    const index = images.length;
    images.push({
      mime: asset.mime,
      base64: chunks.join(''),
      name: `article-image-${index + 1}.${extension}`,
    });
    withAssets = withAssets.replaceAll(
      `<img src="${source}"`,
      `<img src="https://autobot.invalid/article-image/${index}"`,
    );
  }
  return { html: withAssets, images };
}
