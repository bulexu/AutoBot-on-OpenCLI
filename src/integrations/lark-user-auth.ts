import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

type AuthResult = {
  ok?: boolean;
  appId?: string;
  identities?: { user?: { tokenStatus?: string; scope?: string } };
  error?: { code?: string | number; subtype?: string; message?: string };
  code?: number;
  verification_url?: string;
  device_code?: string;
};

function cli(args: string[], input?: string, timeout = 30_000, home?: string): Promise<AuthResult> {
  const pkg = createRequire(import.meta.url).resolve('@larksuite/cli/package.json');
  const executable = join(
    dirname(pkg),
    'bin',
    process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli',
  );
  const env: NodeJS.ProcessEnv = { ...process.env, ...(home ? { HOME: home, USERPROFILE: home } : {}) };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LARKSUITE_CLI_')) delete env[key];
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      { env, timeout, windowsHide: true },
      (error, stdout, stderr) => {
        for (const output of [stdout, stderr]) {
          try {
            const parsed = JSON.parse(output) as AuthResult;
            if (!error || parsed.ok === false) return resolve(parsed);
          } catch {
            /* CLI configuration may return plain text. */
          }
        }
        if (error) reject(new Error('内置 lark-cli 授权命令失败或等待超时'));
        else resolve({});
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

export async function ensureLarkDocumentAuthorization(
  appId: string,
  appSecret: string,
  openAuthorization: ((url: string) => Promise<void>) | undefined,
  options: { profile: string; scopes: string[]; home?: string },
) {
  const { profile, scopes } = options;
  const runCli = (args: string[], input?: string, timeout?: number) =>
    cli(args, input, timeout, options.home);
  const statusArgs = ['--profile', profile, 'auth', 'status', '--json'];
  const status = await runCli(statusArgs);
  const user = status.identities?.user;
  if (status.appId && status.appId !== appId)
    throw new Error('本机飞书用户授权配置与流程的 App ID 不一致');
  if (
    status.appId === appId &&
    ['valid', 'needs_refresh'].includes(user?.tokenStatus ?? '') &&
    scopes.every((scope) => user?.scope?.split(/\s+/).includes(scope))
  ) {
    // A real user API call lets the bundled CLI refresh and persist the credentials.
    const check = await runCli([
      '--profile',
      profile,
      'api',
      'GET',
      '/open-apis/authen/v1/user_info',
      '--as',
      'user',
    ]);
    if (check.ok !== false && (check.code === undefined || check.code === 0)) return;

    const current = await runCli(statusArgs);
    const tokenStatus = current.identities?.user?.tokenStatus;
    const rejected =
      ['token_missing', 'token_expired', 'token_invalid'].includes(check.error?.subtype ?? '') ||
      [99991668, 99991677, 99991679].includes(Number(check.error?.code ?? check.code));
    if (tokenStatus !== 'expired' && !rejected)
      throw new Error('暂时无法验证飞书用户授权，请稍后重试');
  }
  if (!openAuthorization) throw new Error('飞书文档需要用户授权，请在客户端手动运行一次流程');
  if (!status.appId) {
    const result = await runCli(
      [
        'config',
        'init',
        '--name',
        profile,
        '--app-id',
        appId,
        '--app-secret-stdin',
        '--brand',
        'feishu',
      ],
      appSecret,
    );
    if (result.ok === false) throw new Error(result.error?.message ?? '无法配置飞书应用');
  }

  const login = ['--profile', profile, 'auth', 'login'];
  const pending = await runCli([...login, '--scope', scopes.join(' '), '--no-wait', '--json']);
  const url = URL.parse(pending.verification_url ?? '');
  if (
    !pending.device_code ||
    url?.origin !== 'https://accounts.feishu.cn' ||
    url.username ||
    url.password ||
    !url.pathname.startsWith('/oauth/')
  )
    throw new Error(pending.error?.message ?? '飞书未返回有效的用户授权链接');
  await openAuthorization(pending.verification_url!);
  const result = await runCli(
    [...login, '--device-code', pending.device_code, '--json'],
    undefined,
    610_000,
  );
  if (result.ok === false) throw new Error(result.error?.message ?? '飞书用户授权未完成');
  const authorized = await runCli(statusArgs);
  if (
    authorized.appId !== appId ||
    !['valid', 'needs_refresh'].includes(authorized.identities?.user?.tokenStatus ?? '')
  )
    throw new Error('飞书用户授权未生效，请重新运行');
}
