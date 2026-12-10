import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { exportFlowPackage, importFlowPackage } from '../src/flow/package.ts';
import { OpenCliRunner } from '../src/runtime/opencli-runner.ts';
import { bundledOpenCliEntry } from '../src/integrations/opencli.ts';
import { RunStore } from '../src/storage/run-store.ts';
import { bindingFields } from '../src/desktop/flow-bindings.ts';

test('reimporting a script flow changes business behavior without changing the runner', async () => {
  const profileDirectory = await mkdtemp(join(tmpdir(), 'autobot-script-'));
  const database = join(profileDirectory, 'runs.sqlite');
  try {
    const runner = new OpenCliRunner({
      node: process.env.AUTOBOT_SMOKE_ELECTRON ?? process.execPath,
      electronAsNode: Boolean(process.env.AUTOBOT_SMOKE_ELECTRON),
      openCliEntry: bundledOpenCliEntry(),
      profileDirectory,
      database,
    });
    const packageFor = (status: string) =>
      importFlowPackage(
        exportFlowPackage(
          {
            id: 'portable-business',
            version: '1.0.0',
            schemaVersion: 1,
            endpoints: [],
            inputs: [{ key: 'title', label: 'Title', type: 'string' }],
          },
          {
            steps: [
              {
                id: 'business',
                op: 'script.run',
                entry: 'scripts/entry.mjs',
                files: {
                  'scripts/entry.mjs': `import MarkdownIt from 'markdown-it'; const md = new MarkdownIt(); console.log(JSON.stringify({ok:true,data:{report:[{title:md.renderInline(process.argv.find(x=>x.startsWith('--title=')).slice(8)),status:${JSON.stringify(status)}}]}}));`,
                },
                argv: { title: 'title' },
                env: {},
                credentials: [],
              },
            ],
          },
        ),
      );
    for (const status of ['first', 'updated-from-flow']) {
      const flow = packageFor(status);
      const result = await runner.run({
        ...flow,
        taskId: flow.manifest.id,
        mode: 'preview',
        bindings: { inputs: { title: 'Example' } },
      });
      const store = new RunStore(database);
      try {
        assert.ok(result);
        assert.equal(store.pages(store.recentRuns()[0].id, 'business')[0].status, status);
      } finally {
        store.close();
      }
    }
  } finally {
    await rm(profileDirectory, { recursive: true, force: true });
  }
});

test('subscription package embeds all business modules and declares its credentials', async () => {
  const flow = importFlowPackage(await readFile('examples/subscription-process.flow'));
  assert.equal(flow.workflow.steps[0].op, 'script.run');
  const step = flow.workflow.steps[0];
  if (step.op !== 'script.run') throw new Error('Expected script');
  assert.ok(step.files['scripts/subscription-review.mjs'].includes('manualConfirmed'));
  assert.ok(step.files['scripts/subscription-process.mjs'].includes('generatePromotion'));
  assert.ok(bindingFields(flow.workflow).credentials.some((x) => x.name === 'llm_ak'));
});

test('script imports reject traversal and attempts to overwrite runtime dependencies', () => {
  for (const path of [
    'scripts/../../escape.mjs',
    'src/execute.ts',
    'node_modules/package/index.js',
  ]) {
    assert.throws(
      () =>
        exportFlowPackage(
          { id: 'invalid-script', version: '1.0.0', schemaVersion: 1, endpoints: [] },
          {
            steps: [
              {
                id: 'run',
                op: 'script.run',
                entry: path,
                files: { [path]: 'throw Error()' },
                argv: {},
                env: {},
                credentials: [],
              },
            ],
          },
        ),
      /Invalid script path/,
    );
  }
});
