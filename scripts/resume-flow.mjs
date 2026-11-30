import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { importFlowPackage } from '../src/flow/package.ts';
import { executeFlow } from '../src/runtime/execute.ts';

const [file, database, runId, inputsFile] = process.argv.slice(2);
if (!file || !database || !runId || !inputsFile)
  throw new Error(
    'Usage: node scripts/resume-flow.mjs <flow> <runs.sqlite> <run-id> <inputs.json>',
  );
const flow = importFlowPackage(await readFile(file));
const inputs = JSON.parse(await readFile(inputsFile, 'utf8'));
const db = new DatabaseSync(database, { readOnly: true });
try {
  const run = db.prepare('SELECT task_id, failed_step FROM runs WHERE id = ?').get(runId);
  if (!run?.failed_step || run.task_id !== flow.manifest.id)
    throw new Error('运行记录与流程不匹配或没有失败步骤');
  const start = flow.workflow.steps.findIndex((step) => step.id === run.failed_step);
  if (start < 0) throw new Error('失败步骤不存在');
  const outputs = {};
  for (const step of flow.workflow.steps.slice(0, start)) {
    if (step.op === 'bitable.upsert' || step.op.startsWith('browser.'))
      throw new Error('恢复前序步骤包含写入或浏览器操作，需单独核对结果');
    const trace = db
      .prepare('SELECT status FROM run_steps WHERE run_id=? AND step_id=?')
      .get(runId, step.id);
    const pages = db
      .prepare('SELECT records FROM run_pages WHERE run_id=? AND step_id=? ORDER BY page')
      .all(runId, step.id);
    if (trace?.status !== 'succeeded' || !pages.length)
      throw new Error('无法恢复，缺少步骤缓存：' + step.id);
    outputs[step.id] = pages.flatMap((page) => JSON.parse(page.records));
  }
  const result = await executeFlow(flow.manifest, flow.workflow, {
    mode: 'preview',
    inputs,
    resume: { stepId: run.failed_step, outputs },
    fetch: async () => {
      throw new Error('断点预览禁止重新请求接口');
    },
  });
  console.log(JSON.stringify(result, null, 2));
} finally {
  db.close();
}
