import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { RunStore } from '../src/storage/run-store.ts';
import { resolve } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunQueue } from '../src/runtime/run-queue.ts';

test('runs one job at a time and admits waiting jobs in order after success or failure', async () => {
  const queue = new RunQueue();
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
  assert.deepEqual(started, [0]);
  for (let i = 0; i < 7; i++) {
    release[i]();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const result = await settled;
  assert.equal(peak, 1);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(result[0].status, 'rejected');
  assert.equal(result.filter((item) => item.status === 'fulfilled').length, 6);
});

test('OpenCliRunner serializes submitted runs and snapshots their inputs', async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'autobot-queue-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { OpenCliRunner } = await import('../src/runtime/opencli-runner.ts');
  const runner = new OpenCliRunner({
    node: process.execPath,
    openCliEntry: resolve('fixture'),
    profileDirectory: resolve('fixture'),
    database: resolve(directory, 'runs.sqlite'),
  });
  const starts: number[] = [];
  const release: (() => void)[] = [];
  const fixture = runner as unknown as {
    execute: (request: { inputs: { value: number } }) => Promise<unknown>;
  };
  fixture.execute = async (request) => {
    starts.push(request.inputs.value);
    await new Promise<void>((resolve) => release.push(resolve));
    if (request.inputs.value === 1) throw new Error('fixture failure');
    return request.inputs.value;
  };
  const submit = (value: number) => {
    const request = {
      taskId: 'fixture',
      manifest: {
        id: 'fixture',
        version: '1.0.0',
        schemaVersion: 1,
        endpoints: [{ method: 'GET', origin: 'https://example.com', path: '/' }],
      },
      workflow: {
        steps: [{ id: 'read', op: 'http.read', url: 'https://example.com/', recordsPath: '$' }],
      },
      mode: 'preview' as const,
      inputs: { value },
    };
    const pending = runner.run(request);
    request.inputs.value = 99;
    return pending;
  };
  const jobs = Promise.allSettled([submit(1), submit(2), submit(3)]);
  assert.deepEqual(starts, [1]);
  const store = new RunStore(resolve(directory, 'runs.sqlite'));
  t.after(() => store.close());
  assert.deepEqual(
    store.recentRuns().map((row) => row.status),
    ['queued', 'queued', 'running'],
  );
  assert.equal(store.recentRuns()[0].started_at, null);
  for (let index = 0; index < 3; index++) {
    release[index]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(starts, [1, 2, 3].slice(0, Math.min(index + 2, 3)));
  }
  assert.equal((await jobs)[0].status, 'rejected');
});
