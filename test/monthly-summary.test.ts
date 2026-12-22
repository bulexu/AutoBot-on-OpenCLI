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
    const { workflow: packaged } = importFlowPackage(
      await readFile(new URL('../examples/' + name + '.flow', import.meta.url)),
    );
    const workflow =
      packaged.steps[0]?.op === 'script.run'
        ? (packaged.steps[0].config as { workflow: typeof packaged }).workflow
        : packaged;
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
    const ixspy = name === 'ixspy-monthly-sales';
    assert.equal(october[amazon || ixspy ? '销量' : '国内线上销量'], 5);
    assert.equal(october[amazon ? '预估销额' : ixspy ? '销额预估' : '国内线上销额预估'], 80);
    assert.equal(october[amazon || ixspy ? '客单价' : '国内线上客单价'], 16);
    assert.equal(october.产品线, '产品线一、产品线二');
    const november = result.records.find((row) => row.月份 === '2026-11')!;
    assert.equal(november[amazon || ixspy ? '客单价' : '国内线上客单价'], 0);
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

test('ixspy sums website order.inc directly without cumulative differencing', async () => {
  const definition = JSON.parse(
    await readFile(new URL('../examples/ixspy-monthly-sales.json', import.meta.url), 'utf8'),
  );
  const step = definition.workflow.steps[0].config.workflow.steps.find(
    (step: { id: string }) => step.id === 'monthly',
  );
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
            response: { error: { code: 0 }, data: { daily: points } },
          },
        ],
      },
    })) as { records: { fields?: { 销量: number }; warning?: string; notice?: string }[] };
  const direct = await calculate([
    { date: '2026-11-01', inc: 76, price: '5' },
    { date: '2026-11-02', inc: -171, price: '5' },
    { date: '2026-11-30', inc: 241, price: '5' },
  ]);
  assert.equal(direct.records[0].fields?.销量, 317);
  const negative = await calculate([{ date: '2026-11-30', inc: -5, price: '5' }]);
  assert.equal(negative.records[0].fields?.销量, 0);
  const empty = await calculate([]);
  assert.equal(empty.records[0].fields, undefined);
  assert.match(empty.records[0].warning ?? '', /未返回 order.inc 数据/);
});

test('ixspy skips an empty product id without aborting other candidates', async () => {
  const definition = JSON.parse(
    await readFile(new URL('../examples/ixspy-monthly-sales.json', import.meta.url), 'utf8'),
  );
  const step = definition.workflow.steps[0].config.workflow.steps.find(
    (step: { id: string }) => step.id === 'candidates',
  );
  const result = (await flowExpression(step.expression)({
    inputs: { month: '2026-11' },
    sources: {
      products: [
        { 产品名: 'T3', 产品线: '骑行台', 公司: 'CYCPLUS', 监控状态: '监控中', 产品ID: null },
        {
          产品名: 'T2',
          产品线: '骑行台',
          公司: 'CYCPLUS',
          监控状态: '监控中',
          产品ID: '1005003968783405',
        },
      ],
    },
  })) as { records: { product_id?: number; warning?: string }[] };
  assert.equal(result.records.filter((row) => row.product_id).length, 1);
  assert.match(result.records.find((row) => row.warning)?.warning ?? '', /缺少产品 ID/);
});
