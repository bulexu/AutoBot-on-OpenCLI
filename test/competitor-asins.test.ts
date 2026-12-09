import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { importFlowPackage } from '../src/flow/package.ts';
import { flowExpression } from '../src/flow/expression.ts';

test('competitor site cells split both semicolons and preserve valid ASINs around invalid entries', async () => {
  const { workflow } = importFlowPackage(
    await readFile(new URL('../examples/competitor-sales-declarative.flow', import.meta.url)),
  );
  const step = workflow.steps.find((step) => step.id === 'candidates');
  assert.ok(step?.op === 'records.transform');
  const result = (await flowExpression(step.expression)({
    mode: 'replay',
    inputs: {},
    sources: {
      rates: [{ 国家: '美国', 代码: 'US', 货币: 'USD', 汇率: 7 }],
      competitors: [
        {
          监控状态: '监控中',
          产品名: '测试',
          产品线: '码表',
          公司: '测试公司',
          美国: ' B0F4CZC5PB;B0FBGDF329；b0fbgdr81b;;错误； ',
        },
        {
          监控状态: '监控中',
          产品名: '测试',
          产品线: '码表',
          公司: '测试公司',
          美国: { link: 'https://www.amazon.com/dp/B0F4CZC5PB?ref=test' },
        },
      ],
    },
  })) as { records: { asin?: string; warning?: string }[] };
  assert.deepEqual(
    result.records.filter((row) => row.asin).map((row) => row.asin),
    ['B0F4CZC5PB', 'B0FBGDF329', 'B0FBGDR81B'],
  );
  assert.equal(result.records.filter((row) => row.warning).length, 1);
});
