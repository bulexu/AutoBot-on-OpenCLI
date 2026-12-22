import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { executeFlow } from '../../src/runtime/execute.ts';
import { bindServices } from '../../src/runtime/service-bindings.ts';
import { countCall, useWorkerCallStats } from '../../src/runtime/call-stats.mjs';
import { chartDaily } from './chart.mjs';

useWorkerCallStats();
const session = 'autobot-ixspy-chart';
function browser(...args) {
  const env = { ...process.env };
  delete env.IXSPY_LARK_APP_ID;
  delete env.IXSPY_LARK_APP_SECRET;
  countCall('opencli');
  let text;
  try {
    text = execFileSync(
      process.execPath,
      [
        ...JSON.parse(process.env.AUTOBOT_OPENCLI_PREFIX ?? '[]'),
        process.env.AUTOBOT_OPENCLI_ENTRY ??
          fileURLToPath(
            new URL('../node_modules/@jackwener/opencli/dist/src/main.js', import.meta.url),
          ),
        'browser',
        '--session',
        session,
        ...args,
      ],
      {
        env,
        encoding: 'utf8',
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  } catch {
    throw new Error('OpenCLI 浏览器调用失败，请检查连接和 ixspy 登录状态');
  }
  const result = JSON.parse(text);
  if (!result.ok) throw new Error('OpenCLI 未能访问 ixspy 页面，请检查浏览器连接');
  return result.data;
}

try {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const config = JSON.parse(input);
  const { values } = parseArgs({
    options: {
      month: { type: 'string' },
      requestIntervalMs: { type: 'string' },
      preview: { type: 'boolean' },
    },
  });
  const mode = values.preview || process.env.AUTOBOT_FLOW_MODE === 'preview' ? 'preview' : 'replay';
  const credentials = new Map([
    ['lark-app-id', { origin: 'https://open.feishu.cn', value: process.env.IXSPY_LARK_APP_ID }],
    [
      'lark-app-secret',
      { origin: 'https://open.feishu.cn', value: process.env.IXSPY_LARK_APP_SECRET },
    ],
  ]);
  const page = browser('open', 'https://ixspy.com/');
  if (new URL(page.url).origin !== 'https://ixspy.com') throw new Error('ixspy 页面地址异常');
  // Validate the actual authenticated read endpoint before any batch or write.
  countCall('api');
  const check = browser(
    'eval',
    `async () => {
    if(location.origin!=='https://ixspy.com') return {valid:false};
    try {const r=await fetch('/goods-chart',{method:'POST',credentials:'include',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'},body:new URLSearchParams({id:${JSON.stringify(config.authenticationProbeId)},time:'365'}),signal:AbortSignal.timeout(30000)});
      if(!r.ok||r.redirected) return {valid:false};
      const d=await r.json();return {valid:(!d.error||Number(d.error.code)===0)&&typeof d.data?.order?.inc==='object'&&d.data.order.inc!==null};
    }catch{return {valid:false};}
  }`,
  );
  if (!check.valid)
    throw new Error('ixspy Cookie 可用性检查失败，请在浏览器重新登录 ixspy 后再运行');
  const outputs = new Map();
  const result = await executeFlow(config.manifest, config.workflow, {
    ...bindServices(credentials, {}),
    mode,
    credentials,
    inputs: { month: values.month, requestIntervalMs: Number(values.requestIntervalMs ?? 1000) },
    savePage: (step, _page, rows) => outputs.set(step, [...(outputs.get(step) ?? []), ...rows]),
    fetch: async (url, init) => {
      if (new URL(url).href !== 'https://ixspy.com/goods-chart') return fetch(url, init);
      const request = JSON.parse(init.body);
      const id = String(request.id);
      if (!/^[1-9][0-9]{0,15}$/.test(id)) throw new Error('商品 ID 无效');
      countCall('api');
      const response = browser(
        'eval',
        `async () => {
        if (location.origin !== 'https://ixspy.com') throw new Error('ixspy 页面未绑定');
        const r = await fetch('/goods-chart', {method:'POST',credentials:'include',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'},body:new URLSearchParams({id:${JSON.stringify(id)},time:'365'}),signal:AbortSignal.timeout(30000)});
        if (!r.ok) return {status:r.status};
        return {status:r.status,data:await r.json()};
      }`,
      );
      if (response.status !== 200) throw new Error('ixspy 登录失效或接口不可用');
      return Response.json({
        error: { code: 0 },
        data: { daily: chartDaily(response.data, values.month) },
      });
    },
  });
  console.log(
    JSON.stringify({
      ok: true,
      data: {
        ...result,
        report: (outputs.get('monthly') ?? []).map((row) => ({
          ...row.fields,
          notice: row.notice,
          error: row.warning,
        })),
      },
    }),
  );
} catch (error) {
  console.log(
    JSON.stringify({ ok: false, error: { code: 'IXSPY_WEB_FAILED', message: error.message } }),
  );
  process.exitCode = 1;
} finally {
  try {
    browser('close');
  } catch {
    /* release only this Flow session */
  }
}
