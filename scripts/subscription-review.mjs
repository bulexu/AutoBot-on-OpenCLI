import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, extname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import mammoth from 'mammoth';
import MarkdownIt from 'markdown-it';

const markdownParser = new MarkdownIt();
const profile = 'autobot-subscription';
const scopes =
  'offline_access wiki:node:read bitable:app docx:document:readonly drive:file:download';
const wiki = 'AfAOwB4SJisSRFkAwwycAoD1nJb';
const submissions = 'tblqraxL7KgN4tgE';
const dictionary = 'tbly2D2JDIZuB9cK';
const submissionView = 'vewF76u145';
const dictionaryView = 'vew0Q0XCQ3';
const packagePath = createRequire(import.meta.url).resolve('@larksuite/cli/package.json');
const larkBinary = join(
  dirname(packagePath),
  'bin',
  process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli',
);
const larkHome = process.env.AUTOBOT_LARK_HOME ?? homedir();

function larkProcess(args, options) {
  if (!existsSync(larkBinary)) throw new Error('Autobot 自带的 lark-cli 二进制缺失，请检查安装包');
  return execFileSync(larkBinary, args, {
    ...options,
    env: { ...process.env, HOME: larkHome, USERPROFILE: larkHome },
    windowsHide: true,
  });
}

function lark(args, cwd, downloadPath) {
  let output;
  let failed = false;
  try {
    output = larkProcess([...args, '--profile', profile, '--as', 'user'], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    failed = true;
    output = error.stdout || error.stderr;
    if (!output) throw new Error(`飞书命令执行失败（${error.code ?? error.signal ?? 'unknown'}）`);
  }
  if (!failed && downloadPath && existsSync(downloadPath)) return;
  const result = JSON.parse(output);
  if (failed || result.ok === false || (result.code && result.code !== 0)) {
    const error = result.error ?? result;
    if (error.subtype === 'token_missing') {
      throw new Error(
        '飞书 CLI 无可用的用户凭证。请运行 npm run subscription:review -- --authorize',
      );
    }
    const detail = error.message ?? error.msg ?? '未知错误';
    const scopes = error.permission_violations?.map((entry) => entry.scope).filter(Boolean);
    throw new Error(
      `${args.slice(0, 2).join(' ')} 失败（${error.code ?? error.subtype ?? 'API'}） ${detail}${scopes?.length ? `，所需权限 ${scopes.join(' ')}` : ''}`,
    );
  }
  return result.data;
}

function api(method, path, params, data) {
  return lark([
    'api',
    method,
    path,
    '--format',
    'json',
    ...(params ? ['--params', JSON.stringify(params)] : []),
    ...(data ? ['--data', JSON.stringify(data)] : []),
  ]);
}

function* list(path, params = {}) {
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

async function readAttachment(attachment, rich) {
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
    lark(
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

async function articleMarkdown(record, columns, rich) {
  const method = cellText(record.fields[columns.method]).trim();
  if (method.includes('附件')) {
    const attachments = record.fields[columns.attachment];
    if (!Array.isArray(attachments) || !attachments.length) throw new Error('投稿记录没有附件');
    const texts = [];
    for (const attachment of attachments) {
      const parts = rich?.parts.length;
      const content = (await readAttachment(attachment, rich)).trim();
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
  if (method.includes('文档') || method.includes('链接')) {
    const url = sourceUrl(record.fields[columns.link]);
    if (rich) rich.sourceUrl = url;
    return lark([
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

export async function runReview(options, { beforePass } = {}) {
  const stages = Object.fromEntries(
    ['read-posts', 'read-words', 'parse-posts', 'review-words', 'save-drafts', 'write-review'].map(
      (id) => [id, { id, rows: 0, failed: 0, durationMs: 0 }],
    ),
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
  if (options.configure) {
    const { SUBSCRIPTION_APP_ID: id, SUBSCRIPTION_APP_SECRET: secret } = process.env;
    if (!id || !secret)
      throw new Error('请在 .env 配置 SUBSCRIPTION_APP_ID 和 SUBSCRIPTION_APP_SECRET');
    larkProcess(['profile', 'add', '--name', profile, '--app-id', id, '--app-secret-stdin'], {
      input: secret,
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 30_000,
    });
  }
  if (process.env.SUBSCRIPTION_APP_ID) {
    const status = JSON.parse(
      larkProcess(['auth', 'status', '--profile', profile, '--json'], {
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
    if (status.appId !== process.env.SUBSCRIPTION_APP_ID)
      throw new Error('飞书 CLI 配置的应用与 SUBSCRIPTION_APP_ID 不一致');
  }
  if (options.authorize) {
    larkProcess(['auth', 'login', '--profile', profile, '--scope', scopes], {
      stdio: 'inherit',
      timeout: 11 * 60_000,
    });
  }
  // A user API call lets the CLI renew an expiring token and persist the rotated token.
  // Local auth status alone does not exercise the refresh path.
  const node = api('GET', '/open-apis/wiki/v2/spaces/get_node', { token: wiki }).node;
  if (node?.obj_type !== 'bitable' || !/^[A-Za-z0-9]+$/.test(node.obj_token))
    throw new Error('知识库节点未解析为多维表格');
  if (options.authorize || options['auth-check']) {
    console.log('飞书用户凭证有效，可以访问投稿多维表格。');
    return;
  }
  const base = node.obj_token;
  const tablePath = (table) => `/open-apis/bitable/v1/apps/${base}/tables/${table}`;
  const submissionFields = [...list(`${tablePath(submissions)}/fields`)];
  const dictionaryFields = [...list(`${tablePath(dictionary)}/fields`)];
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
  const columns = {
    title: field(submissionFields, 'SUBSCRIPTION_TITLE_FIELD', ['作品标题', '文章标题', '标题']),
    method: field(submissionFields, 'SUBSCRIPTION_METHOD_FIELD', ['投稿方式']),
    attachment: field(
      submissionFields,
      'SUBSCRIPTION_ATTACHMENT_FIELD',
      ['投稿上传入口1', '文章附件', '投稿附件', '附件上传', '附件'],
      17,
    ),
    link: field(submissionFields, 'SUBSCRIPTION_LINK_FIELD', [
      '投稿上传入口2',
      '飞书文档链接',
      '文章链接',
      '文档链接',
      '飞书文档',
    ]),
    status: field(submissionFields, 'SUBSCRIPTION_STATUS_FIELD', ['审核状态']),
    feedback: field(submissionFields, 'SUBSCRIPTION_FEEDBACK_FIELD', ['反馈评语'], 1),
  };
  if (beforePass) {
    columns.creator = field(submissionFields, 'SUBSCRIPTION_CREATOR_FIELD', ['创建人'], 1003);
  }
  const termColumn = field(
    dictionaryFields,
    'SUBSCRIPTION_TERM_FIELD',
    ['关键字', '违禁词', '敏感词', '词条'],
    1,
  );
  const stateField = submissionFields.find((entry) => entry.field_name === columns.status);
  if (![1, 3].includes(stateField.type)) throw new Error('审核状态须为文本或单选字段');
  const pass = statusOption(stateField, 'SUBSCRIPTION_PASS_STATUS', '待人工复核');
  const reject = statusOption(stateField, 'SUBSCRIPTION_REJECT_STATUS', '不录用');
  if (pass === reject) throw new Error('通过与不通过状态必须不同');
  const pending = new Set(
    (process.env.SUBSCRIPTION_PENDING_STATUS ?? '待AI初审,待审核,待审批,待AI审核,待AI审批')
      .split(',')
      .map((value) => value.trim()),
  );
  pending.add('');
  if (pending.has(pass) || pending.has(reject)) throw new Error('待审核状态与审核结果重叠');
  const path = `${tablePath(submissions)}/records`;
  const requested = new Set(options.record ?? []);
  const seen = new Set();
  const report = new Map();
  const parsed = [];
  const reviewed = [];
  const cache = options['cache-articles'];
  const records = await measure(
    'read-posts',
    () =>
      [...list(path, { view_id: submissionView })].filter(
        (record) => !requested.size || requested.has(record.record_id),
      ),
    (result) => result.length,
  );
  const terms = await measure(
    'read-words',
    () => {
      const entries = new Map();
      for (const record of list(`${tablePath(dictionary)}/records`, { view_id: dictionaryView })) {
        const term = cellText(record.fields[termColumn]).trim();
        if (term) entries.set(normalized(term), term);
      }
      if (!entries.size) throw new Error('违禁词视图没有可用词条');
      return entries;
    },
    (result) => result.size,
  );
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
        const rich = cache || (options.apply && beforePass) ? { parts: [], images: [] } : undefined;
        const markdown = await articleMarkdown(record, columns, rich);
        if (!markdown && !rich?.parts.length) throw new Error('文章正文为空');
        const article = rich && {
          recordId: id,
          title,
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
      report.set(id, { recordId: id, error: error.message });
    }
  }

  for (const { id, record, title, markdown, article } of parsed) {
    try {
      const { hits, status, feedback, author } = await measure('review-words', () => {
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
        const hits = [
          titleHits.length && `标题命中「${titleHits.join('、')}」`,
          bodyHits.length && `正文命中「${bodyHits.join('、')}」`,
        ].filter(Boolean);
        const status = hits.length ? reject : pass;
        const feedback = hits.length
          ? `${hits.join('；')}。请修改后重新提交审核。`
          : '文章标题和正文均未命中违禁词。';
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
      report.set(id, { recordId: id, error: error.message });
    }
  }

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

  // Finish reviewing the entire batch before any browser or Bitable write.
  if (beforePass) {
    for (const { record, row, article, approved } of reviewed) {
      if (!approved) continue;
      try {
        const draft = await measure('save-drafts', () => {
          checkUnchanged(record);
          return beforePass(article, row.author);
        });
        Object.assign(row, { draftId: draft.draftId, draftUrl: draft.draftUrl });
      } catch (error) {
        report.set(row.recordId, { recordId: row.recordId, error: error.message });
      }
    }
  }

  for (const { record, row } of reviewed) {
    if (report.get(row.recordId).error) continue;
    try {
      await measure('write-review', () => {
        checkUnchanged(record);
        return api('PUT', `${path}/${row.recordId}`, undefined, {
          fields: {
            [columns.status]: row.status,
            [columns.feedback]: row.feedback,
          },
        });
      });
    } catch (error) {
      report.set(row.recordId, {
        recordId: row.recordId,
        error: error.message,
        ...(row.draftId ? { draftId: row.draftId, draftUrl: row.draftUrl } : {}),
      });
    }
  }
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
      configure: { type: 'boolean' },
      authorize: { type: 'boolean' },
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
