import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dueOccurrence, parseFlowPreferences } from '../src/desktop/flow-preferences.ts';
import { resolveInputs } from '../src/flow/inputs.ts';
import type { FlowInput } from '../src/flow/inputs.ts';

test('cron catch-up returns only the latest missed occurrence and never repeats it', () => {
  const since = new Date(2026, 10, 12, 8, 1).getTime();
  const now = new Date(2026, 10, 12, 11, 0).getTime();
  const definitions: FlowInput[] = [{ key: 'period', label: '月份', type: 'month' }];
  const config = parseFlowPreferences(
    { alias: '月报', inputs: { period: '2026-09' }, cron: '0 * * * *' },
    definitions,
    {},
    since,
  );
  assert.equal(config.alias, '月报');
  assert.equal(dueOccurrence(config, now), now);
  assert.equal(dueOccurrence({ ...config, since: now }, now + 1000), undefined);
  assert.throws(
    () => parseFlowPreferences({ alias: '', inputs: {}, cron: '60 * * * *' }, definitions, {}),
    /Cron/,
  );
  assert.deepEqual(resolveInputs(definitions, config.inputs), { period: '2026-09' });
  assert.throws(() => resolveInputs(definitions, { period: '2026-13' }), /YYYY-MM/);
});

test('previous-month defaults cross years and scheduled runs ignore a saved month override', async () => {
  const { inputDefault, resolveInputs } = await import('../src/flow/inputs.ts');
  const { scheduledInputs } = await import('../src/desktop/flow-preferences.ts');
  const month = {
    key: 'month',
    label: '月份',
    type: 'month',
    required: true,
    defaultSource: 'previousMonth',
  } as const;
  assert.equal(inputDefault(month, new Date(2027, 0, 15)), '2026-12');
  assert.equal(inputDefault(month, new Date(2026, 11, 3)), '2026-11');
  assert.equal(resolveInputs([month], { month: '2026-09' }).month, '2026-09');
  const definitions = [
    month,
    { key: 'interval', label: '间隔', type: 'number', default: 1000 } as const,
  ];
  const values = scheduledInputs({ inputs: { month: '2000-01', interval: 2000 } }, definitions);
  assert.equal(values.month, inputDefault(month));
  assert.equal(values.interval, 2000);
});
