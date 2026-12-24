// Runs in a blank browser tab. The parsed document stays inert.
export function prepareDesign(source) {
  // A document without a browsing context parses full documents and fragments without
  // fetching assets or executing markup. Keep the original ancestors while matching CSS.
  const parsed = document.implementation.createHTMLDocument('');
  parsed.documentElement.innerHTML = source;
  const root = parsed.body;
  if (parsed.querySelector('base, link[rel~="stylesheet" i]'))
    throw new Error('暂不支持 base 或外部样式表，请使用内联样式和本地相对路径');
  const scripts = [...parsed.querySelectorAll('script')];
  for (const script of scripts) script.remove();
  const copyButton = root.querySelector('button#copyBtn');
  if (copyButton?.textContent.trim() === '一键复制全文') {
    const parent = copyButton.parentElement;
    copyButton.remove();
    if (parent.tagName === 'DIV' && !parent.childElementCount && !parent.textContent.trim())
      parent.remove();
  }
  let skippedHover = false;
  const containers = new Set('DIV MAIN ARTICLE ASIDE HEADER FOOTER FIGURE FIGCAPTION'.split(' '));
  const tags = new Set(
    'section p span br h1 h2 h3 h4 h5 h6 ul ol li strong b em i u s del sup sub table thead tbody tfoot tr th td blockquote pre code hr a img'
      .toUpperCase()
      .split(' '),
  );
  for (const element of root.querySelectorAll('*')) {
    if (
      element.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      (!tags.has(element.tagName) &&
        !containers.has(element.tagName) &&
        element.tagName !== 'STYLE')
    )
      throw new Error('正文含不支持的标签 <' + element.localName + '>');
  }
  const rules = [];
  for (const style of [...parsed.querySelectorAll('style')]) {
    if (style.media && style.media.trim().toLowerCase() !== 'all')
      throw new Error('暂不支持按媒体条件应用的样式，请使用静态 CSS');
    const sheet = new CSSStyleSheet();
    if (/(?:^|[;}])\s*@/m.test(style.textContent.replace(/\/\*[\s\S]*?\*\//g, '')))
      throw new Error('暂不支持 CSS @规则');
    sheet.replaceSync(style.textContent);
    for (const rule of sheet.cssRules) {
      if (!rule.selectorText || rule.cssRules?.length)
        throw new Error('暂不支持 CSS @规则或嵌套规则');
      // Attribute values can contain commas, combinators and specificity characters.
      // Let Chrome match the original selector and count each attribute as one class.
      const attributes = [];
      const selectorList = rule.selectorText.replace(
        /\[(?:[^\]"']|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')*\]/g,
        (attribute) => '\0' + (attributes.push(attribute) - 1) + '\0',
      );
      for (const group of selectorList.split(',')) {
        const selector = group.trim().replace(/\0(\d+)\0/g, (_, index) => attributes[index]);
        const weighted = group.trim().replace(/\0\d+\0/g, '.attribute');
        if (weighted.includes(':hover')) {
          skippedHover = true;
          continue;
        }
        const compounds = weighted.replace(/\s*[>+~]\s*/g, ' ').split(/\s+/);
        if (!compounds.every((part) => /^(?:[a-z][\w-]*|\*)?(?:[.#][\w-]+)*$/i.test(part) && part))
          throw new Error('暂不支持 CSS 选择器 ' + selector + '，请将相关样式写为内联样式');
        rules.push({
          selector,
          style: rule.style,
          specificity: [
            (weighted.match(/#/g) ?? []).length,
            (weighted.match(/\./g) ?? []).length,
            compounds.filter((part) => /^[a-z]/i.test(part)).length,
          ],
        });
      }
    }
    style.remove();
  }
  rules.sort(
    (a, b) =>
      a.specificity[0] - b.specificity[0] ||
      a.specificity[1] - b.specificity[1] ||
      a.specificity[2] - b.specificity[2],
  );
  const assets = [];
  const assetIndices = new Map();
  const assetUrl = (reference) => {
    if (!reference || reference.includes('autobot.invalid'))
      throw new Error('存在空或无效的图片地址');
    let index = assetIndices.get(reference);
    if (index === undefined) {
      index = assets.push(reference) - 1;
      assetIndices.set(reference, index);
    }
    return 'https://autobot.invalid/article-image/' + index;
  };
  const formatted = [parsed.documentElement, root, ...root.querySelectorAll('*')];
  const matches = formatted.map((element) =>
    rules.filter(({ selector }) => element.matches(selector)),
  );
  for (const [index, element] of formatted.entries()) {
    const inline = element.style.cssText;
    element.removeAttribute('style');
    const apply = (declarations) => {
      for (const name of declarations) {
        const priority = declarations.getPropertyPriority(name);
        if (element.style.getPropertyPriority(name) === 'important' && !priority) continue;
        element.style.setProperty(name, declarations.getPropertyValue(name), priority);
      }
    };
    for (const { style } of matches[index]) apply(style);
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
    if (
      element.tagName === 'IMG' &&
      !element.getAttribute('src')?.trim() &&
      element.hasAttribute('data-src')
    )
      element.setAttribute('src', element.getAttribute('data-src'));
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
      element.setAttribute('src', assetUrl(element.getAttribute('src')?.trim()));
  }
  // UEditor unwraps divs and applies clear:both to paragraphs. Section wrappers
  // keep authored container styling and let text wrap around a floated image group.
  for (const div of root.querySelectorAll([...containers].join(','))) {
    const section = document.createElement('section');
    for (const attribute of div.attributes) section.setAttribute(attribute.name, attribute.value);
    if (div.tagName === 'FIGURE') {
      section.style.marginTop ||= '1em';
      section.style.marginBottom ||= '1em';
      section.style.marginLeft ||= '40px';
      section.style.marginRight ||= '40px';
    }
    while (div.firstChild) section.append(div.firstChild);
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
  const title = parsed.title.trim() || root.querySelector('h1')?.textContent.trim();
  if (!root.textContent.trim() && !root.querySelector('img')) {
    if (scripts.length) throw new Error('跳过脚本后没有静态正文，请先在原应用导出渲染后的 HTML');
    throw new Error('正文为空');
  }
  const cover = root.querySelector('img')?.getAttribute('src').split('/').at(-1);
  const section = parsed.createElement('section');
  if (root.style.cssText) section.style.cssText = root.style.cssText;
  section.innerHTML = root.innerHTML;
  const documentStyle = parsed.documentElement.style.cssText;
  const outer = parsed.createElement('section');
  if (documentStyle) {
    outer.style.cssText = documentStyle;
    outer.append(section);
  }
  const html = (documentStyle ? outer : section).outerHTML;
  if (new TextEncoder().encode(html).length > 500_000)
    throw new Error('转换后的正文排版超过 500 KB，请拆分文章');
  return {
    title,
    html,
    assets,
    cover,
    imageCount: root.querySelectorAll('img').length,
    warnings: [
      ...(scripts.length ? [`已跳过 ${scripts.length} 个脚本，只导入文件中已有的正文。`] : []),
      ...(skippedHover ? ['已跳过鼠标悬停样式，保留正文默认样式。'] : []),
    ],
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
