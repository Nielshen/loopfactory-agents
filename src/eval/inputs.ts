/**
 * What a case's run depends on beside its case and text: the eval library
 * and runner (`evals/lib/`, the runner's `package.json` and lockfile,
 * `src/eval.ts` and `src/eval/`) and, for a case that runs the CLI (its
 * fixture sources `evals/lib/offer-cli.sh`, or a check imports from
 * `src/`), `bin/` and `src/`. Test files (`*.test.ts`) never run in a case
 * and do not count.
 *
 * A record stores the hash of these inputs at its commit (`inputs_hash`), so
 * `release verify` can still match it after a squash merge left that commit
 * out of the clone.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';

/** What every run depends on beside its case and text: the eval library and runner. */
const RUNNER_PATHS: readonly string[] = [
  'evals/lib/',
  'evals/package.json',
  'evals/bun.lock',
  'src/eval.ts',
  'src/eval/',
];
/** What a case that runs the CLI depends on as well. */
const CLI_PATHS: readonly string[] = ['bin/', 'src/'];
const USES_CLI = /offer-cli\.sh|\.\.\/\.\.\/\.\.\/\.\.\/src\//;

/** The sha256 of the case's run inputs at `commit`: of `inputBlobs`. */
export async function inputsHash(
  root: string,
  commit: string,
  name: string,
): Promise<string> {
  const listed = await inputBlobs(root, commit, await runInputs(root, name));
  return createHash('sha256').update(listed).digest('hex');
}

/** The paths a case's run depended on beside its case and text: the runner, and the CLI where the case runs it. */
export async function runInputs(
  root: string,
  name: string,
): Promise<readonly string[]> {
  return [...RUNNER_PATHS, ...((await usesCli(root, name)) ? CLI_PATHS : [])];
}

/** `<blob> <path>` of every file under `paths` at `commit`, test files aside, sorted. */
export async function inputBlobs(
  root: string,
  commit: string,
  paths: readonly string[],
): Promise<string> {
  const listed = await exec(['git', 'ls-tree', '-r', commit, '--', ...paths], {
    cwd: root,
  });
  if (listed.code !== 0)
    throw new Error(`git ls-tree failed: ${listed.stderr.trim()}`);
  return listed.stdout
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [meta = '', path = ''] = line.split('\t');
      return `${meta.split(' ')[2] ?? ''} ${path}`;
    })
    .filter((line) => !line.endsWith('.test.ts'))
    .toSorted()
    .join('\n');
}

/** Whether a case runs the CLI: its fixture offers it, or a check imports its code. */
async function usesCli(root: string, name: string): Promise<boolean> {
  const listed = await exec(
    [
      'git',
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      `evals/cases/${name}`,
    ],
    { cwd: root },
  );
  for (const file of listed.stdout.split('\n').filter((line) => line !== '')) {
    const text = await Bun.file(join(root, file)).text();
    if (USES_CLI.test(text)) return true;
  }
  return false;
}
