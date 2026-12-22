import { runScriptWorker } from './script-worker.ts';
import { RunQueue } from './run-queue.ts';
import { withCallStats } from './call-stats.mjs';
import { executeFlow } from './execute.ts';
import { parseOpenCliDoctor } from './opencli-doctor.ts';
import { tagStepFailure } from './failure.ts';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertEndpoint, at, validateFlow } from '../flow/workflow.ts';
import { OpenCliError, runOpenCli } from '../integrations/opencli.ts';
import { RunStore } from '../storage/run-store.ts';
import type { ExecutionOptions } from './execute.ts';
import { describeProcessFailure, failureStep } from './failure.ts';
import { bindServices, validateServiceBindings } from './service-bindings.ts';
import type { ServiceBindings } from './service-bindings.ts';
import { resolveInputs } from '../flow/inputs.ts';

type RunnerOptions = {
  node: string;
  openCliEntry: string;
  profileDirectory: string;
  database: string;
  nodeArgs?: string[];
  electronAsNode?: boolean;
};

type RunRequest = {
  taskId: string;
  interactive?: boolean;
  manifest: unknown;
  workflow: unknown;
  mode: ExecutionOptions['mode'];
  credentials?: ExecutionOptions['credentials'];
  bindings?: ServiceBindings;
};

const electronBootstrap = fileURLToPath(
  new URL('../integrations/opencli-electron.mjs', import.meta.url),
);
const commandModule = new URL('../integrations/opencli-command.ts', import.meta.url).href;

export class OpenCliRunner {
  private options: RunnerOptions;
  private readonly queue = new RunQueue(1);
  private pluginReady?: Promise<void>;

  constructor(options: RunnerOptions) {
    const { node, openCliEntry, profileDirectory, database } = options;
    if (![node, openCliEntry, profileDirectory, database].every(isAbsolute))
      throw new Error('OpenCLI runner paths must be absolute');
    this.options = options;
  }

  private command(args: string[], timeoutMs: number, entry = this.options.openCliEntry) {
    const { node, nodeArgs, electronAsNode, profileDirectory } = this.options;
    return {
      executable: node,
      args: [...(nodeArgs ?? []), ...(electronAsNode ? [electronBootstrap] : []), entry, ...args],
      timeoutMs,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) =>
            /^(path|systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(key),
          ),
        ),
        ...(electronAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        HOME: profileDirectory,
        USERPROFILE: profileDirectory,
      },
    };
  }

  async version() {
    const command = this.command(['--version'], 5000);
    return new Promise<string>((resolve, reject) => {
      execFile(
        command.executable,
        command.args,
        {
          env: command.env,
          timeout: command.timeoutMs,
          maxBuffer: 4096,
          windowsHide: true,
        },
        (error, stdout) => {
          const version = stdout.trim();
          if (error || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) {
            reject(new Error('OpenCLI 启动检查失败'));
          } else resolve(version);
        },
      );
    });
  }

  async doctor() {
    const command = this.command(['doctor'], 20_000);
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        command.executable,
        command.args,
        { env: command.env, timeout: command.timeoutMs, maxBuffer: 128 * 1024, windowsHide: true },
        (error, output) => (error ? reject(error) : resolve(output)),
      );
    });
    return parseOpenCliDoctor(stdout);
  }

  async run(request: RunRequest) {
    const snapshot = structuredClone(request);
    const validated = validateFlow(snapshot.manifest, snapshot.workflow);
    const inputs = resolveInputs(
      validated.manifest.inputs ?? [],
      snapshot.bindings?.inputs ??
        (snapshot.bindings?.month ? { month: snapshot.bindings.month } : {}),
    );
    snapshot.bindings = { ...snapshot.bindings, inputs };
    const store = new RunStore(this.options.database);
    const runId = store.enqueue(snapshot.taskId, snapshot.mode);
    store.saveParameters(
      runId,
      (validated.manifest.inputs ?? []).map((input) => ({
        key: input.key,
        label: input.label,
        value: inputs[input.key] ?? null,
      })),
    );
    store.close();
    return this.queue.run(async () => {
      const current = new RunStore(this.options.database);
      try {
        current.begin(runId);
        return await this.execute(snapshot, runId);
      } catch (error) {
        if (!current.failure(runId))
          current.finish(runId, 'incomplete', {
            code: 'WORKFLOW_FAILED',
            message: error instanceof Error ? error.message : '运行失败',
          });
        throw error;
      } finally {
        current.close();
      }
    });
  }

  private async execute(request: RunRequest, runId: string) {
    const bindings = validateServiceBindings(request.bindings);
    const { manifest, workflow } = validateFlow(request.manifest, request.workflow);
    const { profileDirectory, database } = this.options;
    const pluginDirectory = join(profileDirectory, '.opencli', 'plugins', 'autobot');
    this.pluginReady ??= (async () => {
      await mkdir(pluginDirectory, { recursive: true });
      await writeFile(join(pluginDirectory, 'package.json'), '{"type":"module"}\n');
      await writeFile(
        join(pluginDirectory, 'run.js'),
        `
import { cli } from '@jackwener/opencli/registry';
import { executeOpenCliCommand } from ${JSON.stringify(commandModule)};

cli({
  site: 'autobot',
  name: 'run',
  description: 'Execute a validated Autobot workflow',
  browser: false,
  access: 'write',
  async func() {
    try {
      return { protocol: 'autobot.v1', ok: true, data: await executeOpenCliCommand(process.stdin) };
    } catch (error) {
      // The message is the only diagnostic the desktop UI gets, so it travels
      // back inside the envelope. It never contains credential values.
      const message = error instanceof Error ? error.message : String(error);
      return {
        protocol: 'autobot.v1',
        ok: false,
        error: { code: 'WORKFLOW_FAILED', message },
      };
    }
  },
});
`,
      );
    })().catch((error) => {
      this.pluginReady = undefined;
      throw error;
    });
    await this.pluginReady;

    const store = new RunStore(database);
    try {
      return await withCallStats(database, runId, async () => {
        let result: unknown;
        try {
          if (workflow.steps[0]?.op === 'script.run') {
            result = await executeFlow(manifest, workflow, {
              mode: request.mode,
              inputs: bindings.inputs,
              savePage: (step, page, rows) => store.savePage(runId, step, page, rows),
              onStep: (step) => store.saveStep(runId, step),
              script: (step, parameters, mode) =>
                runScriptWorker(
                  step,
                  parameters,
                  mode,
                  request.credentials,
                  profileDirectory,
                  async (entry, args, env, input) => {
                    const command = this.command(args, 0, entry);
                    return (await runOpenCli(
                      {
                        ...command,
                        kind: 'script',
                        env: {
                          ...command.env,
                          ...env,
                          AUTOBOT_FLOW_INTERACTIVE: request.interactive ? '1' : '0',
                          AUTOBOT_OPENCLI_ENTRY: this.options.openCliEntry,
                          AUTOBOT_OPENCLI_PREFIX: JSON.stringify([
                            ...(this.options.nodeArgs ?? []),
                            ...(this.options.electronAsNode ? [electronBootstrap] : []),
                          ]),
                        },
                      },
                      input,
                    )) as Record<string, unknown>;
                  },
                ),
            });
          } else if (
            workflow.steps.some((step) => step.op === 'browser.open' || step.op === 'browser.title')
          ) {
            const session = 'autobot-' + runId;
            const browserCommand = (args: string[]) =>
              runOpenCli(this.command(['browser', ...args, '--session', session], 30_000), null);
            try {
              result = await executeFlow(manifest, workflow, {
                ...bindServices(request.credentials ?? new Map(), bindings),
                mode: request.mode,
                inputs: bindings.inputs ?? (bindings.month ? { month: bindings.month } : undefined),
                credentials: request.credentials,
                savePage: (step, page, rows) => store.savePage(runId, step, page, rows),
                onStep: (step) => store.saveStep(runId, step),
                browser: async (step) => {
                  const response = await browserCommand(
                    step.op === 'browser.open' ? ['open', step.url] : ['state', '--diagnostics'],
                  );
                  const url = at(response, 'url');
                  if (typeof url !== 'string') throw new Error('OpenCLI 未返回浏览器页面地址');
                  assertEndpoint(manifest, new URL(url), 'GET');
                  if (new URL(url).href !== new URL(step.url).href)
                    throw new Error('浏览器页面与流程声明的地址不一致');
                  if (step.op === 'browser.open') return { url };
                  const title = at(response, 'diagnostics.title');
                  if (typeof title !== 'string') throw new Error('OpenCLI 未返回页面标题');
                  return { url, title };
                },
              });
            } finally {
              await browserCommand(['close']).catch(() => undefined);
            }
          } else {
            result = await runOpenCli(this.command(['autobot', 'run', '-f', 'json'], 0), {
              manifest,
              workflow,
              database,
              runId,
              mode: request.mode,
              bindings,
              credentials: Array.from(request.credentials ?? [], ([name, credential]) => ({
                name,
                ...credential,
              })),
            });
          }
        } catch (error) {
          // The worker may already have recorded the reason. Read it back so the
          // parent does not overwrite a good diagnosis with a bare status.
          const recorded = store.failure(runId);
          const detail = error instanceof OpenCliError ? error.detail : undefined;
          const message =
            recorded?.message ??
            detail ??
            (failureStep(error) && error instanceof Error ? error.message : undefined) ??
            describeProcessFailure('WORKFLOW_FAILED');
          const step = recorded?.step ?? failureStep(error);
          store.finish(runId, 'incomplete', {
            code:
              recorded?.code ?? (error instanceof OpenCliError ? error.code : 'WORKFLOW_FAILED'),
            message,
            step,
          });
          const failed = new Error(`运行失败（${runId}）：${message}`, { cause: error });
          throw step ? tagStepFailure(failed, step) : failed;
        }
        const warnings = at(result, 'warnings');
        if (Array.isArray(warnings) && warnings.length) {
          store.finish(runId, 'incomplete', {
            code: 'PARTIAL_RESULT',
            message: warnings.join('\n'),
          });
        } else store.finish(runId, 'succeeded');
        return { runId, result };
      });
    } finally {
      store.close();
    }
  }
}
