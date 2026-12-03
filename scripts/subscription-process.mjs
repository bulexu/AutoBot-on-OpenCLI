import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { generateImage } from '../src/integrations/image-generation.mjs';
import { runDraft } from './subscription-draft.mjs';
import { runReview } from './subscription-review.mjs';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    cover: { type: 'string' },
    record: { type: 'string' },
    preview: { type: 'boolean' },
  },
});

async function main() {
  const { url, record, preview } = values;
  let body = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) body += chunk;
  const config = body ? JSON.parse(body) : undefined;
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

  return runReview(
    { apply: !preview, record: recordIds },
    {
      config,
      beforePass: async (article, author) => {
        const presentation = config?.draftPresentation;
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const file = join(directory, `${account}-${article.recordId}.json`);
        const checksum = createHash('sha256')
          .update(JSON.stringify({ article, author, presentation }))
          .digest('hex');
        if (existsSync(file)) {
          const receipt = JSON.parse(readFileSync(file, 'utf8'));
          if (!receipt.draftId) {
            throw new Error('上次保存结果待核对，请先检查订阅号未发送列表，避免重复创建草稿');
          }
          if (receipt.checksum !== checksum) {
            throw new Error('这条投稿已有草稿，内容已变化，请先人工核对原草稿');
          }
          return receipt;
        }
        let draftOptions = { url, ...coverOptions, author, articleData: article };
        if (presentation) {
          if (!article.column) throw new Error('投稿缺少意向栏目，无法按栏目生成封面');
          const image = await generateImage({
            endpoint: process.env.AUTOBOT_IMAGE_URL?.trim(),
            model: process.env.AUTOBOT_IMAGE_MODEL?.trim(),
            apiKey: process.env.AUTOBOT_IMAGE_AK?.trim(),
            size: presentation.imageSize,
            prompt:
              presentation.imagePrompt +
              '\n' +
              JSON.stringify({ title: article.title, column: article.column }),
          });
          const format = (text) => text.replaceAll('{{author}}', () => author);
          draftOptions = {
            ...draftOptions,
            cover: undefined,
            coverData: image.bytes,
            coverMime: image.mime,
            normalizeCover: true,
            author: format(presentation.authorTemplate),
            footer: presentation.footer.map(format),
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
