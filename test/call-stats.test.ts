import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RunStore } from '../src/storage/run-store.ts';
import { countCall, withCallStats } from '../src/runtime/call-stats.mjs';
import { runOpenCli } from '../src/integrations/opencli.ts';

test('run counters survive failure, aggregate child CLI calls and keep runs isolated', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'autobot-calls-'));
  const database = join(directory, 'runs.sqlite');
  const store = new RunStore(database);
  try {
    const first = store.start('one', 'preview');
    const second = store.start('two', 'replay');
    const moduleUrl = new URL('../src/runtime/call-stats.mjs', import.meta.url).href;
    await assert.rejects(
      withCallStats(database, first, async () => {
        await fetch('http://127.0.0.1:1').catch(() => undefined);
        countCall('api');
        await runOpenCli(
          {
            executable: process.execPath,
            args: [
              '--input-type=module',
              '-e',
              `import {useWorkerCallStats,countCall} from ${JSON.stringify(moduleUrl)};
           useWorkerCallStats();countCall('larkcli');countCall('api');
           console.log(JSON.stringify({protocol:'autobot.v1',ok:true,data:{}}));`,
            ],
            cwd: directory,
            env: { ...process.env },
            timeoutMs: 5000,
          },
          {},
        );
        throw new Error('partial failure');
      }),
      /partial failure/,
    );
    assert.deepEqual(store.callCounts(first), { api: 3, opencli: 1, larkcli: 1 });
    assert.deepEqual(store.callCounts(second), { api: 0, opencli: 0, larkcli: 0 });
    countCall('api');
    assert.equal(store.callCounts(first)?.api, 3);
    store.finish(first, 'incomplete');
    assert.equal(store.callCounts(first)?.opencli, 1);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
