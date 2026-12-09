import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunQueue } from '../src/runtime/run-queue.ts';

test('runs four jobs concurrently and admits waiting jobs in order after success or failure', async () => {
  const queue = new RunQueue(4);
  const release: (() => void)[] = [];
  const started: number[] = [];
  let active = 0;
  let peak = 0;
  const jobs = Array.from({ length: 7 }, (_, index) =>
    queue.run(async () => {
      started.push(index);
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => release.push(resolve));
      active--;
      if (index === 0) throw new Error('fixture');
      return index;
    }),
  );
  const settled = Promise.allSettled(jobs);
  assert.deepEqual(started, [0, 1, 2, 3]);
  for (let i = 0; i < 7; i++) {
    release[i]();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const result = await settled;
  assert.equal(peak, 4);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(result[0].status, 'rejected');
  assert.equal(result.filter((item) => item.status === 'fulfilled').length, 6);
});
