/**
 * The live runner's own package (`evals/package.json`): its pinned versions,
 * the `runner` string a record carries, and the install on first use. The
 * root install never holds promptfoo or the Agent SDK.
 */
import { join } from 'node:path';
import { exec, isRecord } from '../check/shared.ts';

const RUNNER_PACKAGES = ['promptfoo', '@anthropic-ai/claude-agent-sdk'];

/** `promptfoo@<pinned version>`, from `evals/package.json`. */
export async function runnerName(root: string): Promise<string> {
  const pinned = await pinnedVersions(root);
  return `promptfoo@${pinned.get('promptfoo') ?? 'unknown'}`;
}

/**
 * Installs the runner into `evals/node_modules` from its lockfile when a
 * package is missing or not at its pinned version, then checks it again.
 */
export async function ensureRunner(root: string): Promise<void> {
  const evalsDir = join(root, 'evals');
  if ((await mismatches(root)).length === 0) return;
  const installed = await exec(
    [process.execPath, 'install', '--frozen-lockfile'],
    { cwd: evalsDir },
  );
  if (installed.code !== 0)
    throw new Error(`installing the runner failed: ${installed.stderr.trim()}`);
  const left = await mismatches(root);
  if (left.length > 0)
    throw new Error(`runner not at its pinned versions: ${left.join(', ')}`);
}

async function mismatches(root: string): Promise<string[]> {
  const pinned = await pinnedVersions(root);
  const wrong: string[] = [];
  for (const name of RUNNER_PACKAGES) {
    const file = Bun.file(
      join(root, 'evals', 'node_modules', name, 'package.json'),
    );
    const installed: unknown = (await file.exists())
      ? await file.json()
      : undefined;
    const version =
      isRecord(installed) && typeof installed.version === 'string'
        ? installed.version
        : undefined;
    if (version !== pinned.get(name))
      wrong.push(
        `${name} ${version ?? 'missing'} (pinned ${pinned.get(name) ?? 'nothing'})`,
      );
  }
  return wrong;
}

async function pinnedVersions(root: string): Promise<Map<string, string>> {
  const manifest: unknown = await Bun.file(
    join(root, 'evals', 'package.json'),
  ).json();
  const dependencies = isRecord(manifest) ? manifest.dependencies : undefined;
  const pinned = new Map<string, string>();
  if (isRecord(dependencies))
    for (const [name, version] of Object.entries(dependencies))
      if (typeof version === 'string') pinned.set(name, version);
  return pinned;
}
