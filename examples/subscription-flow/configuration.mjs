function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid ' + label);
  return value;
}
function string(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid ' + label);
  return value;
}
export function validateSubscriptionConfig(value) {
  const config = object(value, '投稿流程配置');
  if (config.cover !== undefined) {
    const cover = object(config.cover, '封面配置');
    for (const key of ['sourceLabel', 'nextLabel', 'confirmLabel']) {
      if (string(cover[key], key).length > 80) throw new Error('封面控件名称过长');
    }
    const png = string(cover.pngBase64, '内嵌 PNG 封面');
    if (
      png.length > 350_000 ||
      !png.startsWith('iVBORw0KGgo') ||
      png.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(png)
    )
      throw new Error('内嵌封面必须是 256 KiB 以内的 PNG');
  }
  const token = (value, label, prefix = '') => {
    if (!new RegExp(`^${prefix}[A-Za-z0-9]+$`).test(string(value, label)))
      throw new Error(`无效的${label}`);
  };
  token(config.wiki, '知识库节点');
  for (const key of ['submissions', 'dictionary']) {
    const table = object(config[key], key);
    token(table.table, '表 ID', 'tbl');
    token(table.view, '视图 ID', 'vew');
    if (key === 'dictionary') string(table.field, '违禁词字段');
  }
  const fields = object(config.fields, '投稿字段');
  const required = ['title', 'method', 'attachment', 'link', 'status', 'feedback', 'creator'];
  if (config.draftPresentation !== undefined) {
    required.push('column');
    const presentation = object(config.draftPresentation, '草稿内容配置');
    for (const key of ['authorTemplate', 'imagePrompt', 'imageSize'])
      string(presentation[key], key);
    if (presentation.imageQuality !== undefined) string(presentation.imageQuality, '生图质量');
    if (!Array.isArray(presentation.footer) || !presentation.footer.length)
      throw new Error('草稿片尾必须至少有一行');
    for (const line of presentation.footer) string(line, '片尾');
  }
  if (fields.promotion !== undefined) required.push('promotion');
  const names = required.map((key) => string(fields[key], key));
  if (Object.keys(fields).length !== required.length || new Set(names).size !== names.length)
    throw new Error('投稿字段必须完整且互不重复');
  const methods = object(config.methods, '投稿方式');
  if (string(methods.attachment, '附件投稿方式') === string(methods.document, '文档投稿方式'))
    throw new Error('投稿方式必须不同');
  const review = object(config.review, '审核规则');
  const pass = string(review.pass, '通过状态');
  const reject = string(review.reject, '拒绝状态');
  if (
    !Array.isArray(review.pending) ||
    !review.pending.length ||
    review.pending.some(
      (status) => typeof status !== 'string' || status === pass || status === reject,
    ) ||
    pass === reject
  )
    throw new Error('审核状态配置无效');
  if (review.documentAccessDenied !== undefined)
    string(review.documentAccessDenied, '文档无权限提示');
  string(review.passFeedback, '通过评语');
  string(review.rejectFeedback, '拒绝评语');
  for (const key of ['manualConfirmed', 'draftSaved'])
    if (review[key] !== undefined) string(review[key], key);
  const stages = config.stages;
  const reads = ['read-posts', 'read-words'];
  if (
    !Array.isArray(stages) ||
    stages.length !== 6 ||
    !reads.every((stage) => stages.slice(0, 2).includes(stage)) ||
    stages.slice(2).join(',') !== 'parse-posts,review-words,save-drafts,write-review'
  )
    throw new Error('投稿阶段必须先读取、解析和审核，再保存草稿和回写');
}
