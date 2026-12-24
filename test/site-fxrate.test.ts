import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { importFlowPackage } from '../src/flow/package.ts';
import { executeFlow, type ExecutionOptions } from '../src/runtime/execute.ts';

test('Shopee fetches each currency once, skips failed rates, and previews without writing', async () => {
  const { manifest, workflow } = importFlowPackage(
    await readFile(new URL('../examples/shopee-monthly-sales.flow', import.meta.url)),
  );
  const siteRates = [
    { 国家: '菲律宾', 汇率: 9 },
    { 国家: '马来西亚', 货币: 'php', 汇率: 8 },
    { 国家: '泰国', 货币: 'THB', 汇率: 7 },
  ];
  const products = siteRates.map(({ 国家 }, index) => ({
    国家,
    产品ID: String(index + 1),
    监控状态: '监控中',
    产品名: 'A',
    公司: 'Fixture',
    产品线: 'A',
  }));
  const currencies: string[] = [];
  const upsert: NonNullable<ExecutionOptions['upsert']> = async (step, rows) => {
    if (step.id !== 'site-fx') return;
    for (const row of rows) {
      const current = siteRates.find((site) => site.国家 === row.国家);
      assert.ok(current);
      assert.deepEqual(Object.keys(row).sort(), ['国家', '汇率']);
      Object.assign(current, row);
    }
  };
  const fetcher: typeof fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body));
    if (new URL(String(input)).hostname === 'meta.magene.cn') {
      if (body.method === 'initialize')
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2024-11-05' },
        });
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      assert.equal(body.params.name, 'today_fxrate');
      const { fromcoin, tocoin } = body.params.arguments;
      assert.equal(tocoin, 'CNY');
      currencies.push(fromcoin);
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [
            {
              text: JSON.stringify({
                code: 0,
                data: { fromcoin, tocoin, money: fromcoin === 'PHP' ? '0.125' : '0' },
              }),
            },
          ],
        },
      });
    }
    assert.ok(['ph', 'my'].includes(body.site));
    return Response.json({
      success: true,
      total: 1,
      data: [{ itemId: body.itemId, site: body.site, timest: '2026-10-01', sales: 2, gmv: 16 }],
    });
  };
  const options = {
    inputs: { month: '2026-10', requestIntervalMs: 0 },
    bitableRead: async (step: { id: string }) => (step.id === 'siteRates' ? siteRates : products),
    credentials: new Map([
      ['menglar-authorization', { origin: 'https://api.menglar.com', value: 'fixture' }],
    ]),
    fetch: fetcher,
    upsert,
  };
  const preview = await executeFlow(manifest, workflow, { ...options, mode: 'preview' });
  assert.deepEqual(currencies, ['PHP', 'THB']);
  assert.deepEqual(
    siteRates.map((site) => site.汇率),
    [9, 8, 7],
  );
  assert.ok(preview.warnings?.some((warning) => warning.includes('THB/CNY')));
  assert.deepEqual(
    preview.writes.find((write) => write.stepId === 'detail')?.records?.map((row) => row.销额),
    [2, 2],
  );
  await executeFlow(manifest, workflow, { ...options, mode: 'replay' });
  assert.deepEqual(
    siteRates.map((site) => site.汇率),
    [0.125, 0.125, 7],
  );
});

test('IXSPY accepts a valid USD/CNY result without the optional MCP isError flag', async () => {
  const { workflow } = importFlowPackage(
    await readFile(new URL('../examples/ixspy-monthly-sales.flow', import.meta.url)),
  );
  const script = workflow.steps[0];
  assert.ok(script.op === 'script.run');
  const { workflow: nested } = script.config as { workflow: typeof workflow };
  const steps = nested.steps.slice(0, 3);
  const request = steps[1];
  assert.ok(request.op === 'http.read' && request.mcpSession);
  const response = {
    code: 0,
    data: { fromcoin: 'USD', tocoin: 'CNY', money: '7.25', date: '2026-12-23' },
  };
  const observed: unknown[] = [];
  await executeFlow(
    {
      id: 'fx-preview',
      version: '1.0.0',
      schemaVersion: 1,
      endpoints: [{ method: 'POST', origin: 'https://meta.magene.cn', path: '/mcp' }],
    },
    { steps },
    {
      mode: 'preview',
      fetch: async (_input, init) => {
        const { method, id, params } = JSON.parse(String(init?.body));
        if (method === 'initialize')
          return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05' } });
        if (method === 'notifications/initialized') return new Response(null, { status: 202 });
        assert.deepEqual(params, {
          name: 'today_fxrate',
          arguments: { fromcoin: 'USD', tocoin: 'CNY' },
        });
        return Response.json({ jsonrpc: '2.0', id, result: { structuredContent: response } });
      },
      savePage: (step, _page, rows) => {
        if (step === 'fx') observed.push(...structuredClone(rows));
      },
    },
  );
  assert.equal((observed[0] as { rate: number }).rate, 7.25);
});
