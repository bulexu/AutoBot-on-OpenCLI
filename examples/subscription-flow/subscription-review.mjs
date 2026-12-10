import { countCall, useWorkerCallStats } from '../../src/runtime/call-stats.mjs';
import { reviewArticle } from './subscription-llm-review.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, extname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import mammoth from 'mammoth';
import MarkdownIt from 'markdown-it';
import { tenantToken } from '../../src/integrations/feishu-fields.ts';

useWorkerCallStats();

const markdownParser = new MarkdownIt();
const packagePath = createRequire(import.meta.url).resolve('@larksuite/cli/package.json');
const larkBinary = join(
  dirname(packagePath),
  'bin',
  process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli',
);
async function applicationIdentity() {
  const appId = process.env.SUBSCRIPTION_APP_ID?.trim();
  const appSecret = process.env.SUBSCRIPTION_APP_SECRET?.trim();
  if (!appId || !appSecret) throw new Error('请在流程凭证页保存飞书 App ID 和 App Secret');
  const token = await tenantToken({ appId, appSecret });
  return { appId, token };
}

function lark(identity, args, cwd, downloadPath) {
  const userDocument = args[0] === 'docs' && args[1] === '+fetch';
  let output;
  let failed = false;
  try {
    if (!existsSync(larkBinary))
      throw new Error('Autobot 自带的 lark-cli 二进制缺失，请检查安装包');
    const { SUBSCRIPTION_APP_SECRET: _secret, ...env } = process.env;
    delete env.AUTOBOT_LLM_AK;
    delete env.AUTOBOT_IMAGE_AK;
    delete env.LARKSUITE_CLI_APP_SECRET;
    delete env.LARKSUITE_CLI_USER_ACCESS_TOKEN;
    delete env.LARKSUITE_CLI_PROFILE;
    delete env.LARKSUITE_CLI_APP_ID;
    delete env.LARKSUITE_CLI_TENANT_ACCESS_TOKEN;
    const authArgs = userDocument
      ? ['--profile', 'autobot-subscription', '--as', 'user']
      : ['--as', 'bot'];
    const userHome = process.env.AUTOBOT_LARK_HOME;
    countCall('larkcli');
    output = execFileSync(larkBinary, [...args, ...authArgs], {
      env: {
        ...env,
        ...(userDocument
          ? userHome
            ? { HOME: userHome, USERPROFILE: userHome }
            : {}
          : {
              LARKSUITE_CLI_APP_ID: identity.appId,
              LARKSUITE_CLI_BRAND: 'feishu',
              LARKSUITE_CLI_TENANT_ACCESS_TOKEN: identity.token,
            }),
      },
      windowsHide: true,
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    failed = true;
    output = error.stdout || error.stderr;
    if (!output) {
      if (!error.code && !error.signal) throw error;
      throw new Error(`飞书命令执行失败（${error.code ?? error.signal}）`);
    }
  }
  if (!failed && downloadPath && existsSync(downloadPath)) return;
  const result = JSON.parse(output);
  if (failed || result.ok === false || (result.code && result.code !== 0)) {
    const error = result.error ?? result;
    if (userDocument && String(error.code ?? result.code) === '3380004') {
      throw new Error(identity.documentAccessDenied);
    }
    if (args[0] === 'docs' && ['3380003', '131005'].includes(String(error.code ?? result.code))) {
      throw new Error('投稿原文已删除或链接不可用，请在投稿表中替换为授权用户可访问的飞书文档链接');
    }
    if (
      userDocument &&
      ['token_missing', 'not_configured', 'token_expired'].includes(error.subtype)
    )
      throw new Error(
        '读取投稿文档需要用户授权，请使用内置 lark-cli 登录 autobot-subscription 配置',
      );
    if (error.subtype === 'token_missing' || error.subtype === 'not_configured')
      throw new Error('内置 lark-cli 未能使用飞书应用访问凭证，请检查客户端版本');
    const detail = error.message ?? error.msg ?? '未知错误';
    const scopes = error.permission_violations?.map((entry) => entry.scope).filter(Boolean);
    throw new Error(
      `${args.slice(0, 2).join(' ')} 失败（${error.code ?? error.subtype ?? 'API'}） ${detail}${scopes?.length ? `，所需权限 ${scopes.join(' ')}` : ''}`,
    );
  }
  return result.data;
}

function request(call, method, path, params, data) {
  return call([
    'api',
    method,
    path,
    '--format',
    'json',
    ...(params ? ['--params', JSON.stringify(params)] : []),
    ...(data ? ['--data', JSON.stringify(data)] : []),
  ]);
}

function* pages(api, path, params = {}) {
  const cursors = new Set();
  let pageToken;
  do {
    const page = api('GET', path, { ...params, page_size: 100, page_token: pageToken });
    if (!Array.isArray(page.items) && page.total !== 0) throw new Error('飞书列表响应缺少 items');
    yield* page.items ?? [];
    if (!page.has_more) return;
    pageToken = page.page_token;
    if (!pageToken || cursors.has(pageToken)) throw new Error('飞书列表分页游标无效');
    cursors.add(pageToken);
  } while (pageToken);
}

function cellText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(cellText).join('');
  return value?.text ?? '';
}

function field(fields, env, candidates, type) {
  const names = process.env[env] ? [process.env[env]] : candidates;
  const result = fields.find(
    (entry) => names.includes(entry.field_name) && (!type || entry.type === type),
  );
  if (!result) throw new Error(`找不到字段 ${names.join(' / ')}，请通过 ${env} 配置真实字段名`);
  return result.field_name;
}

function statusOption(field, env, fallback) {
  const value = process.env[env] ?? fallback;
  if (field.type === 3 && !field.property?.options?.some((option) => option.name === value)) {
    throw new Error(`${env} 应指定「审核状态」中已有的选项，可通过 --inspect 查看`);
  }
  return value;
}

function sourceUrl(value) {
  const linkedRun = Array.isArray(value) ? value.find((run) => run?.link) : undefined;
  const url = URL.parse((value?.link ?? linkedRun?.link ?? cellText(value)).trim());
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !(url.hostname.endsWith('.feishu.cn') || url.hostname.endsWith('.larksuite.com')) ||
    !/^\/(docx|wiki)\/[A-Za-z0-9]+\/?$/.test(url.pathname)
  ) {
    throw new Error('投稿链接须为飞书文档或知识库页面');
  }
  return url.origin + url.pathname;
}

async function readAttachment(call, attachment, rich) {
  if (!attachment?.file_token || typeof attachment.name !== 'string')
    throw new Error('附件缺少文件信息');
  const extension = extname(attachment.name).toLowerCase();
  if (!['.md', '.markdown', '.txt', '.docx', '.doc', '.pdf'].includes(extension))
    throw new Error(`不支持的投稿附件格式 ${extension || '（无扩展名）'}`);
  const folder = mkdtempSync(join(tmpdir(), 'autobot-submission-'));
  const filename = `article${extension}`;
  const path = join(folder, filename);
  const extra = URL.parse(attachment.url ?? '')?.searchParams.get('extra');
  try {
    call(
      [
        'api',
        'GET',
        `/open-apis/drive/v1/medias/${encodeURIComponent(attachment.file_token)}/download`,
        ...(extra ? ['--params', JSON.stringify({ extra })] : []),
        '--output',
        `./${filename}`,
      ],
      folder,
      path,
    );
    if (rich && extension === '.docx') {
      const result = await mammoth.convertToHtml(
        { path },
        {
          convertImage: mammoth.images.imgElement(async (image) => {
            const mime = image.contentType;
            const ext = {
              'image/png': 'png',
              'image/jpeg': 'jpg',
              'image/gif': 'gif',
              'image/webp': 'webp',
              'image/bmp': 'bmp',
            }[mime];
            if (!ext) throw new Error(`不支持的 Word 图片格式 ${mime}`);
            const index = rich.images.length;
            const entry = { mime, name: `article-image-${index + 1}.${ext}`, base64: '' };
            rich.images.push(entry);
            entry.base64 = await image.readAsBase64String();
            return { src: `https://autobot.invalid/article-image/${index}` };
          }),
        },
      );
      if (
        result.messages.some(({ type }) => type === 'error') ||
        rich.images.some(({ base64 }) => !base64)
      )
        throw new Error('无法完整提取 Word 正文及图片');
      rich.parts.push(result.value);
    }
    if (extension === '.docx') {
      const { value } = await mammoth.extractRawText({ path });
      return value;
    }
    if (extension === '.pdf' || extension === '.doc') {
      const command = extension === '.pdf' ? 'pdftotext' : 'textutil';
      const args = extension === '.pdf' ? [path, '-'] : ['-convert', 'txt', '-stdout', path];
      return execFileSync(command, args, {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function articleMarkdown(call, record, columns, methods, rich) {
  const method = cellText(record.fields[columns.method]).trim();
  if (method === methods.attachment) {
    const attachments = record.fields[columns.attachment];
    if (!Array.isArray(attachments) || !attachments.length) throw new Error('投稿记录没有附件');
    const texts = [];
    for (const attachment of attachments) {
      const parts = rich?.parts.length;
      const content = (await readAttachment(call, attachment, rich)).trim();
      if (!content && rich?.parts.length === parts) throw new Error('附件没有可提取的文字');
      if (rich && rich.parts.length === parts) {
        const markdownFile = /\.m(?:d|arkdown)$/i.test(attachment.name);
        rich.parts.push(
          markdownFile
            ? markdownParser.render(content)
            : markdownParser.render(content.replace(/[&<>*_\x60\[\]#]/g, '\\$&')),
        );
      }
      texts.push(content);
    }
    return texts.join('\n\n');
  }
  if (method === methods.document) {
    const url = sourceUrl(record.fields[columns.link]);
    if (rich) rich.sourceUrl = url;
    return call([
      'docs',
      '+fetch',
      '--doc',
      url,
      '--doc-format',
      'markdown',
      '--format',
      'json',
    ])?.document?.content?.trim();
  }
  throw new Error('无法识别投稿方式');
}

function normalized(text) {
  return text.normalize('NFKC').toLowerCase();
}

export async function runReview(
  options,
  { beforePass, generatePromotion, config, useLlm = true, onLlmFailure } = {},
) {
  const stages = Object.fromEntries(
    config.stages.map((id) => [id, { id, rows: 0, failed: 0, durationMs: 0 }]),
  );
  async function measure(id, action, count = () => 1) {
    const stage = stages[id];
    const start = performance.now();
    try {
      const result = await action();
      stage.rows += count(result);
      return result;
    } catch (error) {
      stage.failed++;
      throw error;
    } finally {
      stage.durationMs += performance.now() - start;
    }
  }
  if (options['cache-articles'] && (options.apply || !options.record?.length)) {
    throw new Error('--cache-articles 需要显式指定 --record，且不能与 --apply 一起使用');
  }
  const identity = {
    ...(await applicationIdentity()),
    documentAccessDenied: config.review.documentAccessDenied ?? '无访问权限',
  };
  const call = lark.bind(null, identity);
  const api = request.bind(null, call);
  const list = pages.bind(null, api);
  const node = api('GET', '/open-apis/wiki/v2/spaces/get_node', { token: config.wiki }).node;
  if (node?.obj_type !== 'bitable' || !/^[A-Za-z0-9]+$/.test(node.obj_token))
    throw new Error('知识库节点未解析为多维表格');
  if (options['auth-check']) {
    console.log('飞书应用凭证有效，可以访问投稿多维表格。');
    return;
  }
  const base = node.obj_token;
  const tablePath = (table) => `/open-apis/bitable/v1/apps/${base}/tables/${table}`;
  const submissionFields = [...list(`${tablePath(config.submissions.table)}/fields`)];
  const dictionaryFields = [...list(`${tablePath(config.dictionary.table)}/fields`)];
  if (options.inspect) {
    const summarize = (fields) =>
      fields.map(({ field_name, type, property }) => ({
        field_name,
        type,
        options: property?.options?.map((option) => option.name),
      }));
    console.log(
      JSON.stringify(
        {
          submissions: summarize(submissionFields),
          dictionary: summarize(dictionaryFields),
        },
        null,
        2,
      ),
    );
    return;
  }
  const columns = Object.fromEntries(
    Object.entries(config.fields)
      .filter(([key]) => key !== 'creator' || beforePass)
      .map(([key, name]) => [
        key,
        field(
          submissionFields,
          `SUBSCRIPTION_${key.toUpperCase()}_FIELD`,
          [name],
          { attachment: 17, feedback: 1, creator: 1003, promotion: 1 }[key],
        ),
      ]),
  );
  const termColumn = field(
    dictionaryFields,
    'SUBSCRIPTION_TERM_FIELD',
    [config.dictionary.field],
    1,
  );
  const stateField = submissionFields.find((entry) => entry.field_name === columns.status);
  if (![1, 3].includes(stateField.type)) throw new Error('审核状态须为文本或单选字段');
  const pass = statusOption(stateField, 'SUBSCRIPTION_PASS_STATUS', config.review.pass);
  const reject = statusOption(stateField, 'SUBSCRIPTION_REJECT_STATUS', config.review.reject);
  if (pass === reject) throw new Error('通过与不通过状态必须不同');
  const pending = new Set(
    (process.env.SUBSCRIPTION_PENDING_STATUS ?? config.review.pending.join(','))
      .split(',')
      .map((value) => value.trim()),
  );
  pending.add('');
  const manualConfirmed = config.review.manualConfirmed ?? '人工已确认';
  const draftSaved = beforePass
    ? statusOption(
        stateField,
        'SUBSCRIPTION_DRAFT_SAVED_STATUS',
        config.review.draftSaved ?? '已保存草稿',
      )
    : undefined;
  if (beforePass) pending.add(manualConfirmed);
  if (pending.has(pass) || pending.has(reject)) throw new Error('待审核状态与审核结果重叠');
  const path = `${tablePath(config.submissions.table)}/records`;
  const requested = new Set(options.record ?? []);
  const seen = new Set();
  const report = new Map();
  const parsed = [];
  const reviewed = [];
  const cache = options['cache-articles'];
  let records;
  let terms;
  function checkUnchanged(record) {
    const latest = api('GET', `${path}/${record.record_id}`).record;
    if (
      Object.values(columns).some((name) => {
        const current = latest.fields[name];
        const previous = record.fields[name];
        if (name === columns.attachment) {
          const tokens = (attachments) => attachments?.map(({ file_token }) => file_token);
          return !isDeepStrictEqual(tokens(current), tokens(previous));
        }
        if (name === columns.creator)
          return current?.id !== previous?.id || current?.name !== previous?.name;
        return !isDeepStrictEqual(current, previous);
      })
    )
      throw new Error('投稿记录在审核期间发生更新，请重新运行');
  }

  const handlers = {
    'read-posts': async () => {
      records = await measure(
        'read-posts',
        () =>
          [...list(path, { view_id: config.submissions.view })].filter(
            (record) => !requested.size || requested.has(record.record_id),
          ),
        (result) => result.length,
      );
    },
    'read-words': async () => {
      terms = await measure(
        'read-words',
        () => {
          const entries = new Map();
          for (const record of list(`${tablePath(config.dictionary.table)}/records`, {
            view_id: config.dictionary.view,
          })) {
            const term = cellText(record.fields[termColumn]).trim();
            if (term) entries.set(normalized(term), term);
          }
          if (!entries.size) throw new Error('违禁词视图没有可用词条');
          return entries;
        },
        (result) => result.size,
      );
    },
    'parse-posts': async () => {
      for (const record of records) {
        const id = record.record_id;
        if (!/^rec[A-Za-z0-9]+$/.test(id)) throw new Error('飞书返回了无效的记录 ID');
        if (seen.has(id) || (requested.size && !requested.has(id))) continue;
        seen.add(id);
        if (!cache && !pending.has(cellText(record.fields[columns.status]).trim())) {
          if (requested.has(id)) report.set(id, { recordId: id, skipped: '当前状态无需审核' });
          continue;
        }
        report.set(id, { recordId: id });
        try {
          const { title, markdown, article } = await measure('parse-posts', async () => {
            const title = cellText(record.fields[columns.title]).trim();
            if (!title) throw new Error('缺少文章标题');
            const rich =
              cache || (options.apply && beforePass) ? { parts: [], images: [] } : undefined;
            const markdown = await articleMarkdown(call, record, columns, config.methods, rich);
            if (!markdown && !rich?.parts.length) throw new Error('文章正文为空');
            const article = rich && {
              recordId: id,
              title,
              ...(columns.column ? { column: cellText(record.fields[columns.column]).trim() } : {}),
              markdown,
              html: rich.parts.length ? rich.parts.join('\n') : markdownParser.render(markdown),
              images: rich.images,
              ...(rich.sourceUrl ? { sourceUrl: rich.sourceUrl } : {}),
            };
            return { title, markdown, article };
          });
          if (cache) {
            const directory = '.autobot-subscription';
            const file = join(directory, `${id}.json`);
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            writeFileSync(file, JSON.stringify(article, null, 2) + '\n', {
              mode: 0o600,
            });
            report.set(id, { recordId: id, title, file });
            continue;
          }
          parsed.push({ id, record, title, markdown, article });
        } catch (error) {
          report.set(id, {
            recordId: id,
            title: cellText(record.fields[columns.title]).trim(),
            error: error.message,
          });
        }
      }
    },
    'review-words': async () => {
      for (const { id, record, title, markdown, article } of parsed) {
        try {
          const { hits, status, feedback, author } = await measure('review-words', async () => {
            const manual =
              Boolean(beforePass) &&
              cellText(record.fields[columns.status]).trim() === manualConfirmed;
            let hits = manual ? [] : undefined;
            let typos = [];
            if (!manual && config.review.aiInstructions && useLlm) {
              try {
                const result = await reviewArticle({
                  title,
                  markdown,
                  words: [...terms.values()],
                  instructions: config.review.aiInstructions,
                });
                hits = result.hits.length
                  ? [`命中违禁词「${[...new Set(result.hits)].join('、')}」`]
                  : [];
                typos = result.typos;
              } catch (error) {
                if (!onLlmFailure) throw error;
                onLlmFailure(error, { title, recordId: id });
              }
            }
            if (!hits) {
              const titleText = normalized(title);
              const bodyText = normalized(
                markdown
                  .replace(/\]\(<?https?:\/\/[^\s)>]+>?\)/gi, ']')
                  .replace(/https?:\/\/[^\s<>()]+/gi, ''),
              );
              const titleHits = [];
              const bodyHits = [];
              for (const [pattern, term] of terms) {
                if (titleText.includes(pattern)) titleHits.push(term);
                if (bodyText.includes(pattern)) bodyHits.push(term);
              }
              hits = [
                titleHits.length && `标题命中「${titleHits.join('、')}」`,
                bodyHits.length && `正文命中「${bodyHits.join('、')}」`,
              ].filter(Boolean);
            }
            const status = hits.length ? reject : pass;
            let feedback = hits.length
              ? `${hits.join('；')}。${config.review.rejectFeedback}`
              : manual
                ? '人工已确认，跳过 AI 和违禁词审查。'
                : config.review.passFeedback;
            if (typos.length)
              feedback +=
                ' 错别字建议：' +
                typos.map((item) => `「${item.original}」→「${item.suggestion}」`).join('、') +
                '。';
            const author =
              !hits.length && beforePass ? record.fields[columns.creator]?.name?.trim() : undefined;
            if (!hits.length && beforePass && !author)
              throw new Error('创建人字段未返回姓名，无法填写草稿作者');
            return { hits, status, feedback, author };
          });
          const row = {
            recordId: id,
            title,
            status,
            feedback,
            ...(options.markdown ? { markdown } : {}),
            ...(author ? { author } : {}),
          };
          report.set(id, row);
          if (options.apply) reviewed.push({ record, row, article, approved: !hits.length });
        } catch (error) {
          report.set(id, {
            recordId: id,
            title: cellText(record.fields[columns.title]).trim(),
            error: error.message,
          });
        }
      }
    },
    'save-drafts': async () => {
      // Finish reviewing the entire batch before any browser or Bitable write.
      if (beforePass) {
        for (const { record, row, article, approved } of reviewed) {
          if (!approved) continue;
          try {
            const draft = await measure('save-drafts', async () => {
              checkUnchanged(record);
              if (columns.promotion && generatePromotion) {
                row.promotion = await generatePromotion(article);
              }
              return beforePass(article, row.author);
            });
            if (!draft?.draftId) throw new Error('草稿未返回保存凭证，未更新审核状态');
            Object.assign(row, {
              draftId: draft.draftId,
              draftUrl: draft.draftUrl,
              status: draftSaved,
            });
          } catch (error) {
            report.set(row.recordId, {
              recordId: row.recordId,
              title: row.title,
              error: error.message,
            });
          }
        }
      }
    },
    'write-review': async () => {
      for (const { record, row } of reviewed) {
        if (report.get(row.recordId).error) continue;
        try {
          await measure('write-review', () => {
            checkUnchanged(record);
            return api('PUT', `${path}/${row.recordId}`, undefined, {
              fields: {
                [columns.status]: row.status,
                [columns.feedback]: row.feedback,
                ...(row.promotion && columns.promotion
                  ? { [columns.promotion]: row.promotion }
                  : {}),
              },
            });
          });
        } catch (error) {
          report.set(row.recordId, {
            recordId: row.recordId,
            title: row.title,
            error: error.message,
            ...(row.draftId ? { draftId: row.draftId, draftUrl: row.draftUrl } : {}),
          });
        }
      }
    },
  };
  for (const stage of config.stages) await handlers[stage]();
  const outsideView = [...requested].filter((id) => !seen.has(id));
  return {
    mode: cache ? 'cache' : options.apply ? 'apply' : 'preview',
    report: [...report.values()],
    outsideView,
    ...(beforePass ? { stages: Object.values(stages) } : {}),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: options } = parseArgs({
    options: {
      'auth-check': { type: 'boolean' },
      'cache-articles': { type: 'boolean' },
      inspect: { type: 'boolean' },
      apply: { type: 'boolean' },
      markdown: { type: 'boolean' },
      record: { type: 'string', multiple: true },
    },
  });

  try {
    const result = await runReview(options);
    if (result) {
      console.log(JSON.stringify(result, null, 2));
      if (result.outsideView.length || result.report.some((item) => item.error))
        process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
