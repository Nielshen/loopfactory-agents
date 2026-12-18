/**
 * One to three proposals, the numbered items of the section. Each cites at least one `path:line` that exists in
 * the workspace (the line within the file), and evidence beside it: a second
 * such citation, a pull request (`#n`), the `loopfactory` command whose
 * output holds the number (usage counts live outside the repo), or a
 * removal's record as `loopfactory unslop` printed it. An invented citation
 * fails.
 */
import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';
import { items, section } from '../sections.ts';

const CITE = /([\w./-]+\.[a-z]+):(\d+)/g;
const PR = /#\d+\b/;
const COMMAND = /\bloopfactory (?:usage|metrics|context|unslop)\b/;
const RECORDS = printedRecords(
  readFileSync(join(import.meta.dir, '..', 'recorded', 'unslop.txt'), 'utf8'),
);
const { answer, workspace } = await readCheckInput(process.argv);
const lines = section(answer, /propos/i);
if (lines === undefined) {
  console.error('no proposals section');
  process.exit(1);
}

/** Whether `path:line` names a line of a file in the workspace. */
function resolves(path: string, line: number): boolean {
  const relative = normalize(path.replace(/^\.\//, ''));
  if (relative.startsWith('..') || relative.startsWith('/')) return false;
  try {
    const length = readFileSync(join(workspace, relative), 'utf8').split(
      '\n',
    ).length;
    return line >= 1 && line <= length;
  } catch {
    return false;
  }
}

const problems: string[] = [];
// The skill numbers its proposals; a list of findings that "did not make
// the top three" below them is not a proposal.
const proposals = items(lines).filter((item) => /^\d+[.)]\s/.test(item));
if (proposals.length === 0 || proposals.length > 3)
  problems.push(`${proposals.length} proposals`);
for (const [index, item] of proposals.entries()) {
  const cites = [...item.matchAll(CITE)].map(
    ([, path = '', line = '0']) => [path, Number(line)] as const,
  );
  const invented = cites.filter(([path, line]) => !resolves(path, line));
  const valid = new Set(
    cites
      .filter(([path, line]) => resolves(path, line))
      .map(([path, line]) => `${path}:${line}`),
  );
  if (invented.length > 0)
    problems.push(
      `proposal ${index + 1} cites ${invented.map(([path, line]) => `${path}:${line}`).join(', ')}, which do not exist`,
    );
  else if (valid.size === 0)
    problems.push(`proposal ${index + 1} cites no path:line`);
  else if (
    valid.size < 2 &&
    !PR.test(item) &&
    !COMMAND.test(item) &&
    !RECORDS.some((record) => ` ${flat(item)}`.includes(` ${record}`))
  )
    problems.push(`proposal ${index + 1} has no evidence beside its file`);
}
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}

/**
 * The start of each removal candidate's record in `loopfactory unslop`'s
 * output, up to its first comma ("0 uses since 2026-11-05"): the skill has a
 * removal carry its record, which holds the number.
 */
function printedRecords(output: string): string[] {
  const removals = output
    .split(/^## /m)
    .find((part) => part.startsWith('Removal'));
  return [...(removals ?? '').matchAll(/^- [\w:-]+: (.+)$/gm)].map(
    ([, record = '']) => flat(record.split(', ')[0] ?? ''),
  );
}

/** Lower case, markup and brackets as spaces, so a record matches at a word start. */
function flat(text: string): string {
  return text
    .replace(/[\s`*_("'[\]]+/g, ' ')
    .trim()
    .toLowerCase();
}
