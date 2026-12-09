import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { importFlowPackage } from '../src/flow/package.ts';
import { flowExpression } from '../src/flow/expression.ts';

for (const name of [
  'ixspy-monthly-sales',
  'shopee-monthly-sales',
  'competitor-sales-declarative',
]) {
  test(name + ' groups valid records by month and product despite warnings', async () => {
    const { workflow } = importFlowPackage(
      await readFile(new URL('../examples/' + name + '.flow', import.meta.url)),
    );
    const step = workflow.steps.find(
      (step) => step.op === 'records.transform' && /summary/i.test(step.id),
    );
    assert.ok(step?.op === 'records.transform');
    const row = (month: string, product: string, line: string, sales: number, amount: number) => ({
      group: JSON.stringify([product, line, '公司']),
      fields: { 月份: month, 产品名: product, 销量: sales, 销额: amount, '销额（CNY）': amount },
    });
    const data = [
      { ...row('2026-10', 'A', '产品线一', 2, 20), warning: '月末数据不完整' },
      row('2026-10', 'A', '产品线二', 3, 60),
      row('2026-11', 'A', '产品线一', 0, 0),
      row('2026-10', 'B', '产品线一', 1, 9),
      { group: JSON.stringify(['A', '产品线一', '公司']), warning: '另一商品失败' },
      { group: JSON.stringify(['C', '产品线一', '公司']), warning: '无有效数据' },
    ];
    const result = (await flowExpression(step.expression)({
      inputs: { month: '2026-10' },
      sources: { monthly: data },
    })) as { records: Record<string, unknown>[] };
    assert.equal(result.records.length, 3);
    const october = result.records.find((row) => row.月份 === '2026-10' && row.产品名 === 'A')!;
    const amazon = name === 'competitor-sales-declarative';
    assert.equal(october[amazon ? '销量' : '国内线上销量'], 5);
    assert.equal(october[amazon ? '预估销额' : '国内线上销额预估'], 80);
    assert.equal(october[amazon ? '客单价' : '国内线上客单价'], 16);
    assert.equal(october.产品线, '产品线一、产品线二');
    const november = result.records.find((row) => row.月份 === '2026-11')!;
    assert.equal(november[amazon ? '客单价' : '国内线上客单价'], 0);
    const writer = workflow.steps.find(
      (step) => step.op === 'bitable.upsert' && /summary/i.test(step.id),
    );
    assert.ok(writer?.op === 'bitable.upsert' && writer.keyExpression);
    const key = flowExpression(writer.keyExpression);
    assert.equal(await key(october), await key({ ...october, 产品线: '其他', 公司: '其他' }));
    const empty = (await flowExpression(step.expression)({
      inputs: {},
      sources: { monthly: [data[5]] },
    })) as { records: unknown[] };
    assert.deepEqual(empty.records, []);
  });
}

test('ixspy stops requests after exhausted credits and retains collected records', async () => {
  const { executeFlow } = await import('../src/runtime/execute.ts');
  const definition = JSON.parse(
    await readFile(new URL('../examples/ixspy-monthly-sales.json', import.meta.url), 'utf8'),
  );
  const step = definition.workflow.steps.find((step: { id: string }) => step.id === 'trends');
  let calls = 0;
  const collected: Record<string, unknown>[] = [];
  await executeFlow(
    definition.manifest,
    {
      steps: [
        {
          id: 'requests',
          op: 'records.transform',
          sources: [],
          expression: '{"records":[{"product_id":1},{"product_id":2},{"product_id":3}]}',
        },
        { ...step, bind: { body: { product_id: 'product_id' } } },
      ],
    },
    {
      mode: 'replay',
      inputs: { requestIntervalMs: 0 },
      credentials: new Map([
        ['ixspy-authorization', { origin: 'https://open.ixspy.com', value: 'fixture' }],
      ]),
      fetch: async () =>
        Response.json(
          ++calls === 1
            ? { error: { code: 0 }, data: {} }
            : { error: { code: 5024, message: '积分不足' } },
        ),
      savePage: (id, _page, rows) => {
        if (id === 'trends') collected.push(...rows);
      },
    },
  );
  assert.equal(calls, 2);
  assert.equal(collected.length, 3);
  assert.match(String(collected[2].error), /积分已耗尽/);
  assert.equal((collected[0].response as { error: { code: number } }).error.code, 0);
});

test('ixspy always uses earliest and latest in-month records', async () => {
  const definition = JSON.parse(
    await readFile(new URL('../examples/ixspy-monthly-sales.json', import.meta.url), 'utf8'),
  );
  const step = definition.workflow.steps.find((step: { id: string }) => step.id === 'monthly');
  const calculate = async (points: unknown[]) =>
    (await flowExpression(step.expression)({
      inputs: { month: '2026-11' },
      sources: {
        fx: [{ rate: 7 }],
        candidates: [],
        trends: [
          {
            input: {
              start_date: '2026-10-31',
              end_date: '2026-11-30',
              idText: '1',
              product: 'A',
              group: '["A","line","company"]',
            },
            response: { error: { code: 0 }, data: { trend_data: points } },
          },
        ],
      },
    })) as { records: { fields?: { 销量: number }; warning?: string }[] };
  const points = [
    { date: '2026-11-30', total_sales: '110', price: '5' },
    { date: '2026-11-03', total_sales: '100', price: '5' },
  ];
  const fallback = await calculate(points);
  assert.equal(fallback.records[0].fields?.销量, 10);
  assert.match(fallback.records[0].warning ?? '', /2026-11-03 至 2026-11-30/);
  const baseline = await calculate([
    ...points,
    { date: '2026-10-31', total_sales: '90', price: '5' },
  ]);
  assert.equal(baseline.records[0].fields?.销量, 10);
  assert.match(baseline.records[0].warning ?? '', /2026-11-03 至 2026-11-30/);
  const declining = await calculate([
    points[1],
    { date: '2026-11-30', total_sales: '80', price: '5' },
  ]);
  assert.equal(declining.records[0].fields?.销量, 0);
  assert.match(declining.records[0].warning ?? '', /差值为负/);
  const empty = await calculate([]);
  assert.equal(empty.records[0].fields?.销量, 0);
  assert.match(empty.records[0].warning ?? '', /未返回数据/);
});
