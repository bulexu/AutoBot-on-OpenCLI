import assert from 'node:assert/strict';
import { test } from 'node:test';
const { chartDaily } = (await import(
  new URL('../examples/ixspy-flow/chart.mjs', import.meta.url).href
)) as {
  chartDaily: (response: unknown, month: string) => { date: string; inc: number; price: unknown }[];
};
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('invalid browser login stops before batch reads and writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ixspy-auth-'));
  try {
    const stub = join(dir, 'opencli.mjs');
    await writeFile(
      stub,
      'console.log(JSON.stringify({ok:true,data:process.argv.includes("open")?{url:"https://ixspy.com/"}:{valid:false}}));',
    );
    const definition = JSON.parse(await readFile('examples/ixspy-monthly-sales.json', 'utf8'));
    const child = spawnSync(
      process.execPath,
      ['examples/ixspy-flow/worker.mjs', '--month=2026-11', '--preview'],
      {
        encoding: 'utf8',
        input: JSON.stringify(definition.workflow.steps[0].config),
        env: { ...process.env, AUTOBOT_FLOW_MODE: 'preview', AUTOBOT_OPENCLI_ENTRY: stub },
      },
    );
    assert.equal(child.status, 1);
    const response = JSON.parse(child.stdout);
    assert.equal(response.ok, false);
    assert.match(response.error.message, /Cookie 可用性检查失败/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ixspy chart dates, negative increments, zero values and failures', () => {
  const response = {
    error: { code: 0 },
    data: {
      order: { inc: { '2026-10-31': 30, '2026-11-02': -3, '2026-11-01': 76 } },
      price: { total: { '2026-11-01': '2', '2026-11-02': '3' } },
    },
  };
  assert.deepEqual(
    chartDaily(response, '2026-11').map((r) => r.inc),
    [76, -3],
  );
  assert.equal(chartDaily(response, '2026-09').length, 0);
  assert.throws(() => chartDaily({ error: { code: 401 } }, '2026-11'), /登录/);
  assert.throws(() => chartDaily({ data: {} }, '2026-11'), /order.inc/);
  assert.throws(
    () => chartDaily({ data: { order: { inc: { '2026-11-01': null } } } }, '2026-11'),
    /无效/,
  );
});
