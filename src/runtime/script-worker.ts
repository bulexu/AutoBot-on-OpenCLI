import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import type { ScriptStep, RecordData } from '../flow/workflow.ts';
import type { InputValue } from '../flow/inputs.ts';
import type { ExecutionOptions } from './execute.ts';

export async function runScriptWorker(
  step: ScriptStep,
  parameters: Record<string, InputValue>,
  mode: 'preview' | 'replay',
  credentials: ExecutionOptions['credentials'],
  profileDirectory: string,
  invoke: (
    entry: string,
    args: string[],
    env: Record<string, string>,
    input: unknown,
  ) => Promise<RecordData>,
) {
  const root = await mkdtemp(join(profileDirectory, 'flow-worker-'));
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    const require = createRequire(import.meta.url);
    const modules = dirname(dirname(require.resolve('markdown-it/package.json')));
    await symlink(
      modules,
      join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await symlink(
      fileURLToPath(new URL('../', import.meta.url)),
      join(root, 'src'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    for (const [path, content] of Object.entries(step.files)) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const env: Record<string, string> = {
      AUTOBOT_FLOW_STATE: profileDirectory,
      AUTOBOT_USER_HOME: homedir(),
      AUTOBOT_FLOW_MODE: mode,
    };
    for (const [name, binding] of Object.entries(step.env)) {
      env[name] = binding.credential
        ? (credentials?.get(binding.credential)?.value ?? '')
        : (binding.value ?? '');
    }
    const args = Object.entries(step.argv).flatMap(([flag, key]) =>
      parameters[key] === undefined || parameters[key] === ''
        ? []
        : [`--${flag}=${String(parameters[key])}`],
    );
    if (mode === 'preview') args.push('--preview');
    return await invoke(join(root, step.entry), args, env, step.config ?? null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
