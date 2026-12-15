/**
 * The CLI verbs as removal items of `loopfactory unslop`
 * (docs/plan/self-improvement.md, section 10): every verb `src/cli.ts`
 * dispatches, with the day its dispatch line was first committed, except the
 * verbs a workflow in `.github/workflows/` runs, whose calls no session
 * transcript shows. Outside the harness repo (no `src/cli.ts`) there are none.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { VERBS, cliVerbs } from '../usage/cli-verbs.ts';
import { verbScripts } from '../usage/repo.ts';

const CLI = 'src/cli.ts';
const WORKFLOWS = '.github/workflows';
const RUN_KEY = /^\s*(?:-\s+)?run:\s*/;
/** A `run:` key whose value is a folded block scalar (`>`, `>-`, `>+`). */
const FOLDED_RUN = /^\s*(?:-\s+)?run:\s*>[-+]?\s*$/;

export async function verbItems(
  root: string,
): Promise<{ target: string; shipped: string | undefined }[]> {
  if (!(await Bun.file(join(root, CLI)).exists())) return [];
  const inCi = await workflowVerbs(root);
  const verbs = [...VERBS].filter((verb) => !inCi.has(verb));
  return Promise.all(
    verbs.map(async (verb) => ({
      target: `verb:${verb}`,
      shipped: await dispatchedSince(root, verb),
    })),
  );
}

/** The verbs the repo's workflows run, directly or through a `package.json` script. */
async function workflowVerbs(root: string): Promise<Set<string>> {
  const dir = join(root, WORKFLOWS);
  const files = (await readdir(dir).catch(() => [])).filter((file) =>
    /\.ya?ml$/.test(file),
  );
  const scripts = verbScripts(root);
  const verbs = new Set<string>();
  for (const file of files)
    for (const verb of runVerbs(
      await Bun.file(join(dir, file)).text(),
      scripts,
    ))
      verbs.add(verb);
  return verbs;
}

/**
 * The verbs of a workflow's `run:` lines and run blocks; a folded block
 * (`run: >`) is one command, and comments are skipped.
 */
export function runVerbs(
  workflow: string,
  scripts: ReadonlyMap<string, string>,
): string[] {
  return commands(workflow).flatMap((command) => cliVerbs(command, scripts));
}

/** The command lines of a workflow, each folded block joined into one. */
function commands(workflow: string): string[] {
  const lines = workflow
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'));
  const found: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!FOLDED_RUN.test(line)) {
      found.push(line.replace(RUN_KEY, ''));
      continue;
    }
    const indent = indentOf(line);
    const block: string[] = [];
    while (
      index + 1 < lines.length &&
      ((lines[index + 1] ?? '').trim() === '' ||
        indentOf(lines[index + 1] ?? '') > indent)
    ) {
      index += 1;
      block.push((lines[index] ?? '').trim());
    }
    found.push(block.join(' '));
  }
  return found;
}

function indentOf(line: string): number {
  return /^\s*/.exec(line)?.[0].length ?? 0;
}

/**
 * The day `src/cli.ts` (under any earlier name) first dispatched `verb`, in
 * either quote style; undefined when git does not know it.
 */
async function dispatchedSince(
  root: string,
  verb: string,
): Promise<string | undefined> {
  const log = await exec(
    [
      'git',
      'log',
      '--follow',
      '--format=%cs',
      '-G',
      `verb === ['"]${verb}['"]`,
      '--',
      CLI,
    ],
    { cwd: root },
  );
  if (log.code !== 0) return undefined;
  return log.stdout.split('\n').findLast((day) => day !== '');
}
