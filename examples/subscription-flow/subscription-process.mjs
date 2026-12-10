import { validateSubscriptionConfig } from './configuration.mjs';
import { generatePromotion } from './subscription-promotion.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { generateImage } from '../../src/integrations/image-generation.mjs';
import { runDraft } from './subscription-draft.mjs';
import { runReview } from './subscription-review.mjs';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    cover: { type: 'string' },
    record: { type: 'string' },
    editor: { type: 'string' },
    reviewer: { type: 'string' },
    contact: { type: 'string' },
    promotionPrompt: { type: 'string' },
    coverPrompt: { type: 'string' },
    preview: { type: 'boolean' },
  },
});

async function main() {
  const { url, record, preview } = values;
  let body = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) body += chunk;
  const config = body ? JSON.parse(body) : undefined;
  validateSubscriptionConfig(config);
  const coverData =
    !values.cover && config?.cover?.pngBase64
      ? Buffer.from(config.cover.pngBase64, 'base64')
      : undefined;
  const cover =
    values.cover ??
    (coverData
      ? undefined
      : fileURLToPath(new URL('../assets/subscription-placeholder.png', import.meta.url)));
  const coverOptions = { cover, coverData, coverActions: config?.cover };
  const recordIds = record?.split(/[,，]/).map((id) => id.trim());
  if (recordIds?.some((id) => !/^rec[A-Za-z0-9]+$/.test(id)))
    throw new Error('指定的投稿记录 ID 格式无效');
  const input = await runDraft({
    url,
    ...coverOptions,
    author: '输入校验',
    preview: true,
    articleData: { title: '输入校验', markdown: '输入校验' },
  });
  const account = new URL(input.url).pathname.split('/')[4];
  const directory = process.env.AUTOBOT_SUBSCRIPTION_RECEIPTS;
  if (!preview && (!directory || !isAbsolute(directory))) throw new Error('未配置草稿运行记录目录');

  const warnings = new Set();
  function configured(prefix) {
    const url = URL.parse(process.env[`AUTOBOT_${prefix}_URL`]?.trim() ?? '');
    return (
      url &&
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      Boolean(
        process.env[`AUTOBOT_${prefix}_MODEL`]?.trim() &&
        process.env[`AUTOBOT_${prefix}_AK`]?.trim(),
      )
    );
  }
  const imageReady = configured('IMAGE');
  const llmReady = configured('LLM');
  if (config?.draftPresentation && !imageReady) warnings.add('生图配置缺失或无效，使用占位封面');
  if (config?.review.aiInstructions && !llmReady)
    warnings.add('LLM 配置缺失或无效，使用违禁词表匹配，未检查错别字');
  if (config?.fields?.promotion && !llmReady)
    throw new Error('生成宣传稿需要配置有效的 llm_url、llm_model 和 llm_ak');
  const promotions = new Map();
  const review = await runReview(
    { apply: !preview, record: recordIds },
    {
      config,
      generatePromotion: config?.fields?.promotion
        ? async (article) => {
            const text = await generatePromotion({
              ...article,
              instructions: values.promotionPrompt,
            });
            promotions.set(article.recordId, text);
            return text;
          }
        : undefined,
      useLlm: llmReady,
      onLlmFailure: (error, article) =>
        warnings.add(
          `「${article.title}」AI 审核失败：${error.message}；已降级为违禁词匹配，未检查错别字`,
        ),
      beforePass: async (article, author) => {
        const presentation = config?.draftPresentation;
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const file = join(directory, `${account}-${article.recordId}.json`);
        const { editor, reviewer, contact } = values;
        const names = { author, editor, reviewer, contact };
        const format = (text) =>
          text.replace(/{{(author|editor|reviewer|contact)}}/g, (_match, key) => {
            const value = names[key]?.trim();
            if (!value) throw new Error(`草稿署名缺少流程参数 ${key}`);
            return value;
          });
        const footer = presentation?.footer.map(format);
        const checksum = createHash('sha256')
          .update(
            JSON.stringify({
              article,
              author,
              presentation,
              coverPrompt: values.coverPrompt?.trim() || presentation?.imagePrompt,
              ...(footer?.some(
                (line, index) =>
                  line !== presentation.footer[index].replaceAll('{{author}}', () => author),
              )
                ? { footer }
                : {}),
            }),
          )
          .digest('hex');
        if (existsSync(file)) {
          const receipt = JSON.parse(readFileSync(file, 'utf8'));
          if (!receipt.draftId) {
            throw new Error('上次保存结果待核对，请先检查订阅号未发送列表，避免重复创建草稿');
          }
          if (receipt.checksum !== checksum) {
            throw new Error(
              `本地记录显示已有草稿（ID：${receipt.draftId}），但投稿或排版配置已变化。请先核对订阅号账号 ${account} 的草稿；草稿链接：${receipt.draftUrl ?? '未记录'}`,
            );
          }
          return receipt;
        }
        let draftOptions = { url, ...coverOptions, author, articleData: article };
        if (presentation) {
          let image;
          if (imageReady) {
            try {
              if (!article.column) throw new Error('投稿缺少意向栏目，无法按栏目生成封面');
              image = await generateImage({
                endpoint: process.env.AUTOBOT_IMAGE_URL?.trim(),
                model: process.env.AUTOBOT_IMAGE_MODEL?.trim(),
                apiKey: process.env.AUTOBOT_IMAGE_AK?.trim(),
                size: presentation.imageSize,
                quality: presentation.imageQuality,
                prompt:
                  (values.coverPrompt?.trim() || presentation.imagePrompt) +
                  '\n' +
                  JSON.stringify({
                    title: article.title,
                    column: article.column,
                    summary: promotions.get(article.recordId) ?? article.markdown.slice(0, 2000),
                  }),
              });
            } catch {
              warnings.add('封面生成失败，相关投稿使用占位封面');
            }
          }
          draftOptions = {
            ...draftOptions,
            ...(image
              ? {
                  cover: undefined,
                  coverData: image.bytes,
                  coverMime: image.mime,
                  normalizeCover: true,
                }
              : {}),
            author: format(presentation.authorTemplate),
            footer,
          };
        }
        const result = await runDraft(draftOptions, {
          beforeSave: () =>
            writeFileSync(file, JSON.stringify({ checksum }), { mode: 0o600, flag: 'wx' }),
        });
        const receipt = { checksum, draftId: result.draftId, draftUrl: result.draftUrl };
        const temporary = `${file}.${process.pid}.tmp`;
        writeFileSync(temporary, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
        return receipt;
      },
    },
  );
  return { ...review, warnings: [...warnings] };
}

try {
  console.log(JSON.stringify({ ok: true, data: await main() }));
} catch (error) {
  console.log(
    JSON.stringify({
      ok: false,
      error: { code: 'SUBSCRIPTION_PROCESS_FAILED', message: error.message },
    }),
  );
  process.exitCode = 1;
}
