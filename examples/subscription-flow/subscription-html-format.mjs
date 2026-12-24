// Runs in a blank browser tab. Template contents stay inert while the document is inspected.
export function prepareDesign(source) {
  const template = document.createElement('template');
  const body = source.match(/<body\b([^>]*)>([\s\S]*?)<\/body\s*>/i);
  if (!body) throw new Error('HTML 必须包含完整的 body');
  const head = document.createElement('template');
  head.innerHTML = source.slice(0, body.index);
  template.innerHTML = '<section data-design-root ' + body[1] + '>' + body[2] + '</section>';
  const root = template.content.firstElementChild;
  if (template.content.childElementCount !== 1 || root?.tagName !== 'SECTION')
    throw new Error('HTML 正文结构无效');
  root.removeAttribute('data-design-root');

  const tags =
    'section div p span br h1 h2 h3 h4 h5 h6 ul ol li strong b em i u s del sup sub table thead tbody tfoot tr th td blockquote pre code hr a img'
      .toUpperCase()
      .split(' ');
  if (head.content.querySelector('link[rel~="stylesheet" i]'))
    throw new Error('请将外部样式表内联到 HTML');
  const rules = [];
  for (const style of [
    ...head.content.querySelectorAll('style'),
    ...root.querySelectorAll('style'),
  ]) {
    const sheet = new CSSStyleSheet();
    if (/@/.test(style.textContent)) throw new Error('暂不支持 CSS @规则');
    sheet.replaceSync(style.textContent);
    for (const rule of sheet.cssRules) {
      for (const selector of rule.selectorText.split(',').map((value) => value.trim())) {
        if (!/^(?:body|[a-z][\w-]*|[.#][\w-]+)$/i.test(selector))
          throw new Error('暂不支持该 CSS 选择器，请将相关样式写为内联样式');
        rules.push({
          selector,
          style: rule.style,
          priority: selector[0] === '#' ? 2 : selector[0] === '.' ? 1 : 0,
        });
      }
    }
    style.remove();
  }
  rules.sort((a, b) => a.priority - b.priority);
  const assets = [];
  const assetUrl = (reference) => {
    if (!reference || reference.includes('autobot.invalid'))
      throw new Error('存在空或无效的图片地址');
    let index = assets.indexOf(reference);
    if (index < 0) index = assets.push(reference) - 1;
    return 'https://autobot.invalid/article-image/' + index;
  };
  const formatted = [root, ...root.querySelectorAll('*')];
  for (const element of formatted) {
    if (!tags.includes(element.tagName)) throw new Error('正文含不支持的标签 ' + element.tagName);
    const inline = element.style.cssText;
    element.removeAttribute('style');
    const apply = (declarations) => {
      for (const name of declarations) {
        const priority = declarations.getPropertyPriority(name);
        if (element.style.getPropertyPriority(name) === 'important' && !priority) continue;
        element.style.setProperty(name, declarations.getPropertyValue(name), priority);
      }
    };
    for (const { selector, style } of rules) {
      if (selector.toLowerCase() === 'body' ? element === root : element.matches(selector))
        apply(style);
    }
    const original = document.createElement('div');
    original.style.cssText = inline;
    apply(original.style);
    for (const name of [...element.style]) {
      const value = element.style.getPropertyValue(name);
      if (
        name.startsWith('--') ||
        /(?:var|attr|image-set|image|paint|element|cross-fade)\(/i.test(value)
      )
        throw new Error('正文含不支持的动态 CSS');
      if (/url\(/i.test(value)) {
        if (name !== 'background-image') throw new Error('仅支持 CSS 背景图片');
        element.style.setProperty(
          name,
          value.replace(/url\("(.*?)"\)/gi, (_, reference) => 'url("' + assetUrl(reference) + '")'),
          element.style.getPropertyPriority(name),
        );
        if (
          /url\((?!"https:\/\/autobot\.invalid\/article-image\/\d+"\))/i.test(
            element.style.getPropertyValue(name),
          )
        )
          throw new Error('背景图片地址无法解析');
      }
    }
    for (const name of element.getAttributeNames()) {
      if (name === 'style') continue;
      if (element.tagName === 'IMG' && ['alt', 'width', 'height', 'src'].includes(name)) continue;
      if (element.tagName === 'A' && name === 'href') {
        if (!/^https?:\/\//i.test(element.getAttribute(name)))
          throw new Error('正文链接须为 HTTP(S) 地址');
        continue;
      }
      if (['TD', 'TH'].includes(element.tagName) && ['rowspan', 'colspan'].includes(name)) continue;
      if (element.tagName === 'OL' && name === 'start') continue;
      if (name === 'srcset') throw new Error('请为每张图片指定单一 src');
      element.removeAttribute(name);
    }
    if (element.tagName === 'IMG')
      element.setAttribute('src', assetUrl(element.getAttribute('src')));
  }
  // UEditor unwraps divs and applies clear:both to paragraphs. Section wrappers
  // keep authored container styling and let text wrap around a floated image group.
  for (const div of root.querySelectorAll('div')) {
    const section = document.createElement('section');
    for (const attribute of div.attributes) section.setAttribute(attribute.name, attribute.value);
    section.append(...div.childNodes);
    div.replaceWith(section);
  }
  for (const paragraph of root.querySelectorAll('p')) {
    if (!paragraph.style.clear) paragraph.style.clear = 'none';
    if (!paragraph.style.marginTop) paragraph.style.marginTop = '1em';
    if (!paragraph.style.marginBottom) paragraph.style.marginBottom = '1em';
  }
  for (const image of root.querySelectorAll('img')) {
    if (
      !['left', 'right'].includes(image.style.cssFloat) ||
      !['SECTION', 'BLOCKQUOTE', 'TD', 'TH'].includes(image.parentElement.tagName)
    )
      continue;
    const frame = document.createElement('section');
    const line = document.createElement('p');
    line.style.cssText = 'clear:none;margin:0;padding:0;line-height:0';
    for (const name of [
      'float',
      'clear',
      'width',
      'max-width',
      'min-width',
      'margin-top',
      'margin-right',
      'margin-bottom',
      'margin-left',
    ]) {
      const value = image.style.getPropertyValue(name);
      if (!value) continue;
      frame.style.setProperty(name, value, image.style.getPropertyPriority(name));
      image.style.removeProperty(name);
    }
    if (!frame.style.width && image.hasAttribute('width')) frame.style.width = image.width + 'px';
    image.style.display = 'block';
    image.style.width = '100%';
    image.style.maxWidth = '100%';
    image.replaceWith(frame);
    frame.append(line);
    line.append(image);
  }
  const title =
    head.content.querySelector('title')?.textContent.trim() ||
    root.querySelector('h1')?.textContent.trim();
  if (!root.textContent.trim() && !root.querySelector('img')) throw new Error('正文为空');
  const cover = root.querySelector('img')?.getAttribute('src').split('/').at(-1);
  return {
    title,
    html: root.outerHTML,
    assets,
    cover,
    imageCount: root.querySelectorAll('img').length,
  };
}

export function snapshotDesign(root) {
  // UE compresses whitespace between tags during parsing and serialization.
  const text = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent.replace(/\s+/g, ' ').trim();
    if (value) text.push(value);
  }
  return {
    text,
    images: [...root.querySelectorAll('img')].map((img) => img.getAttribute('src')),
    wrapping: [...root.querySelectorAll('[style]')].flatMap((element) => {
      const css = element.isConnected
        ? element.ownerDocument.defaultView.getComputedStyle(element)
        : element.style;
      if (element.style.cssFloat) return [['float', css.cssFloat]];
      if (element.style.clear) return [['clear', css.clear]];
      return [];
    }),
    elements: [...root.querySelectorAll('*')].map((element) => [
      element.tagName,
      (() => {
        let depth = 0;
        for (let parent = element.parentNode; parent !== root; parent = parent.parentNode) depth++;
        return depth;
      })(),
      [...element.style]
        .sort()
        .map((name) => [
          name,
          element.style.getPropertyValue(name),
          element.style.getPropertyPriority(name),
        ]),
      ['href', 'alt', 'width', 'height', 'rowspan', 'colspan', 'start'].map((name) =>
        element.getAttribute(name),
      ),
    ]),
  };
}
