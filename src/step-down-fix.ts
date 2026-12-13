/**
 * `loopfactory step-down-fix` (spec 4.1): brings files into step-down order
 * by moving declarations, then proves with the "only moved" comparison that
 * nothing else changed. A file that cannot be fixed is restored and keeps its
 * baseline entries.
 *
 *   loopfactory step-down-fix [file...]   the given files, or the baseline's
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { Io } from './check.ts';
import type { Baseline } from './check/baseline.ts';
import {
  BASELINE_FILE,
  readBaseline,
  writeBaseline,
} from './check/baseline.ts';
import { loadLintConfig, rootRules } from './check/lint-config.ts';
import { exec, isRecord, toolBin } from './check/shared.ts';
import {
  compareMoved,
  cutItems,
  firstLine,
  hasLintDirectiveRange,
} from './items.ts';
import type { Item } from './items.ts';
import { PLUGIN_PATH } from './lint-rules/plugin-path.ts';

const STEP_DOWN_RULES = [
  'loopfactory/step-down-types',
  'loopfactory/step-down-functions',
];
const MAX_PASSES = 5;

export async function stepDownFix(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
): Promise<number> {
  const baseline = await readBaseline(root);
  const files =
    args.length > 0
      ? args.map((file) => relative(root, resolve(root, file)))
      : Object.entries(baseline?.files ?? {})
          .filter(([, counts]) =>
            STEP_DOWN_RULES.some((rule) => (counts[rule] ?? 0) > 0),
          )
          .map(([file]) => file);
  if (files.length === 0) {
    io.log('step-down-fix: no file to fix');
    return 0;
  }
  const originals = new Map<string, string>();
  for (const file of files)
    originals.set(file, await readFile(join(root, file), 'utf8'));
  try {
    return await fixFiles(root, files, originals, baseline, io);
  } catch (error) {
    for (const [file, text] of originals)
      await writeFile(join(root, file), text);
    throw error;
  }
}

/** The passes, the comparison and the baseline update; the caller restores every file on an error. */
async function fixFiles(
  root: string,
  files: readonly string[],
  originals: ReadonlyMap<string, string>,
  baseline: Baseline | undefined,
  io: Io,
): Promise<number> {
  const settings = stepDownSettings(rootRules(await loadLintConfig(root)));
  const failed = new Map<string, string>();
  let remaining = [...files];
  for (let pass = 0; pass < MAX_PASSES && remaining.length > 0; pass += 1) {
    const reports = await stepDownReports(root, remaining, settings);
    const next: string[] = [];
    for (const file of remaining) {
      const fileReports = reports.get(file) ?? [];
      if (fileReports.length === 0) continue;
      try {
        const text = await readFile(join(root, file), 'utf8');
        await writeFile(
          join(root, file),
          moveDeclarations(file, text, fileReports),
        );
        next.push(file);
      } catch (error) {
        failed.set(
          file,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    remaining = next;
  }
  for (const file of remaining)
    failed.set(file, `still out of order after ${MAX_PASSES} passes`);
  let fixed = 0;
  for (const file of files) {
    const before = originals.get(file) ?? '';
    const after = await readFile(join(root, file), 'utf8');
    const reason = failed.get(file);
    if (reason === undefined && after !== before) {
      const comparison = compareMoved(file, before, after);
      if (comparison.problems.length > 0)
        failed.set(file, comparison.problems.join('; '));
      else {
        fixed += 1;
        io.log(
          `fixed  ${file}: moved ${comparison.moved.map((item) => item.name ?? firstLine(item)).join(', ')}`,
        );
        continue;
      }
    }
    const kept = failed.get(file);
    if (kept === undefined) {
      io.log(`ok     ${file}: already in order`);
      continue;
    }
    await writeFile(join(root, file), before);
    io.log(`kept   ${file}: ${kept}`);
  }
  if (baseline !== undefined) {
    for (const file of files)
      if (!failed.has(file)) {
        const counts = { ...baseline.files[file] };
        for (const rule of STEP_DOWN_RULES) delete counts[rule];
        if (Object.keys(counts).length === 0) delete baseline.files[file];
        else baseline.files[file] = counts;
      }
    await writeBaseline(root, baseline);
  }
  io.log(
    `${fixed} fixed, ${failed.size} kept. Next: format, run \`loopfactory check\`, then \`loopfactory moved-only\` over the branch.${baseline === undefined ? '' : ` ${BASELINE_FILE} updated.`}`,
  );
  return failed.size === 0 ? 0 : 1;
}

/**
 * The two step-down rules at `error`, with the options the repo gives them
 * (such as its type-test marker).
 */
function stepDownSettings(
  configured: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    STEP_DOWN_RULES.map((rule) => {
      const setting = configured[rule];
      return [
        rule,
        Array.isArray(setting)
          ? ['error', ...(setting.slice(1) as unknown[])]
          : 'error',
      ];
    }),
  );
}

/** Runs Oxlint with only the two step-down rules; reports per file. */
async function stepDownReports(
  root: string,
  files: readonly string[],
  rules: Record<string, unknown>,
): Promise<Map<string, StepDownReport[]>> {
  const directory = await mkdtemp(join(tmpdir(), 'lf-step-down-'));
  try {
    const config = join(directory, 'oxlintrc.json');
    await writeFile(
      config,
      JSON.stringify({
        plugins: [],
        categories: { correctness: 'off' },
        jsPlugins: [PLUGIN_PATH],
        rules,
      }),
    );
    const result = await exec(
      [
        process.execPath,
        toolBin('oxlint', 'oxlint'),
        '-c',
        config,
        '--format=json',
        ...files,
      ],
      { cwd: root },
    );
    const parsed: unknown = JSON.parse(result.stdout);
    const diagnostics =
      isRecord(parsed) && Array.isArray(parsed.diagnostics)
        ? parsed.diagnostics
        : [];
    const reports = new Map<string, StepDownReport[]>();
    for (const diagnostic of diagnostics) {
      const report = toStepDownReport(diagnostic);
      if (report !== undefined)
        reports.set(report.file, [...(reports.get(report.file) ?? []), report]);
    }
    return reports;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function toStepDownReport(diagnostic: unknown): StepDownReport | undefined {
  if (!isRecord(diagnostic) || typeof diagnostic.message !== 'string')
    return undefined;
  const match =
    /^`([^`]+)` is (?:used|called) further down, last on line (\d+)/.exec(
      diagnostic.message,
    );
  const labels = Array.isArray(diagnostic.labels) ? diagnostic.labels : [];
  const first: unknown = labels[0];
  const span = isRecord(first) && isRecord(first.span) ? first.span : undefined;
  if (match === null || span === undefined) return undefined;
  return {
    file: String(diagnostic.filename),
    name: match[1] ?? '',
    line: Number(span.line),
    lastUserLine: Number(match[2]),
  };
}

/**
 * Moves each reported declaration directly below the item of its last user,
 * after items already placed there that stood before it (spec 4.2).
 */
function moveDeclarations(
  filename: string,
  text: string,
  reports: readonly StepDownReport[],
): string {
  if (hasLintDirectiveRange(filename, text))
    throw new Error(
      'an oxlint/eslint disable or enable range: moving declarations across it would change what is linted',
    );
  const items = cutItems(filename, text);
  const lineAt = (offset: number): number =>
    text.slice(0, offset).split('\n').length;
  const moving = new Map<Item, Item>();
  for (const report of reports) {
    const item = items.find(
      (candidate) =>
        candidate.name === report.name &&
        lineAt(candidate.statementStart) <= report.line &&
        report.line <= lineAt(candidate.end),
    );
    const target = items.findLast(
      (candidate) =>
        lineAt(candidate.start) <= report.lastUserLine &&
        report.lastUserLine <= lineAt(candidate.end),
    );
    if (item === undefined || target === undefined || item === target)
      throw new Error(
        `cannot place \`${report.name}\` from line ${report.line}`,
      );
    moving.set(item, target);
  }
  const order = items.filter((item) => !moving.has(item));
  const byIndexDescending = [...moving.keys()].toSorted(
    (a, b) => b.start - a.start,
  );
  for (const item of byIndexDescending) {
    const target = moving.get(item);
    const at = target === undefined ? -1 : order.indexOf(target);
    if (at === -1) throw new Error(`cannot place \`${item.name ?? ''}\``);
    order.splice(at + 1, 0, item);
  }
  return joinItems(text, items, order);
}

/** Joins items in a new order: a kept upper neighbour keeps its whitespace, others get one empty line. */
function joinItems(
  text: string,
  original: readonly Item[],
  order: readonly Item[],
): string {
  const first = original[0];
  const last = original.at(-1);
  if (first === undefined || last === undefined) return text;
  let output = text.slice(0, first.start);
  order.forEach((item, index) => {
    if (index > 0) {
      const previous = order[index - 1];
      const originalIndex = original.indexOf(item);
      const kept =
        originalIndex > 0 && original[originalIndex - 1] === previous;
      output +=
        kept && previous !== undefined
          ? text.slice(previous.end, item.start)
          : '\n\n';
    }
    output += item.text;
  });
  return output + text.slice(last.end);
}

interface StepDownReport {
  readonly file: string;
  readonly name: string;
  /** Line of the declaration's name. */
  readonly line: number;
  readonly lastUserLine: number;
}
