import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RunStore } from '../src/storage/run-store.ts';

test('queued parameter snapshots survive edits and reopening; legacy runs remain unknown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'autobot-parameters-'));
  const path = join(dir, 'runs.sqlite');
  try {
    let store = new RunStore(path);
    const legacy = store.enqueue('demo', 'preview');
    assert.equal(store.parameters(legacy), undefined);
    const id = store.enqueue('demo', 'replay');
    const parameters = [
      { key: 'month', label: '抓取月份', value: '2026-08' },
      { key: 'enabled', label: '启用', value: false },
      { key: 'optional', label: '可选项', value: null },
    ];
    store.saveParameters(id, parameters);
    parameters[0].value = '2026-11';
    store.close();
    store = new RunStore(path);
    assert.equal(store.parameters(id)?.[0].value, '2026-08');
    assert.equal(store.parameters(id)?.[1].value, false);
    assert.equal(store.parameters(id)?.[2].value, null);
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
