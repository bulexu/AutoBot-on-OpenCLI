import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { importFlowPackage } from '../src/flow/package.ts';
import { flowExpression } from '../src/flow/expression.ts';

test('Shopee splits and deduplicates IDs, skips placeholders, and isolates invalid IDs', async () => {
  const pkg = importFlowPackage(await readFile('examples/shopee-monthly-sales.flow'));
  const step = pkg.workflow.steps.find((s) => s.id === 'candidates');
  assert.ok(step?.op === 'records.transform');
  const row = (产品ID: unknown, 产品名 = 'A', 国家 = '菲律宾') => ({
    产品ID,
    产品名,
    国家,
    公司: 'C',
    产品线: 'L',
    监控状态: '监控中',
  });
  const result = (await flowExpression(step.expression)({
    inputs: { month: '2026-06' },
    sources: {
      rates: [
        { 国家: '菲律宾', 汇率: 1 },
        { 国家: '泰国', 汇率: 1 },
      ],
      products: [
        row('19474098297, 22162947833，15797360861；19474098297, '),
        row('/'),
        row(null),
        row('／ ; -'),
        row('bad; 27256110165;'),
        row(23738116998),
        row('19474098297', 'A', '泰国'),
      ],
    },
  })) as { records: { key?: string; notice?: string; warning?: string }[] };
  assert.deepEqual(
    result.records
      .filter((r) => r.key)
      .map((r) => r.key)
      .sort(),
    [
      'ph/19474098297',
      'ph/22162947833',
      'ph/15797360861',
      'ph/27256110165',
      'ph/23738116998',
      'th/19474098297',
    ].sort(),
  );
  assert.equal(result.records.filter((r) => r.notice).length, 3);
  assert.equal(result.records.filter((r) => r.warning).length, 1);
  assert.match(result.records.find((r) => r.warning)!.warning!, /bad/);
});
