/**
 * The rule test harness (spec 3.16): writes a temporary project with a
 * manifest, a config that switches on one own rule and the fixture files,
 * runs the real Oxlint binary with JSON output (and `--fix` when asked) and
 * returns the sorted reports and the fixed files. Rules are so tested through
 * the same plugin API that runs them in use.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec, isRecord, toolBin } from '../check/shared.ts';
import { PLUGIN_PATH } from './plugin-path.ts';

/** Lints `files` (paths relative to the project root) with one own rule. */
export async function lintFixtures(fixture: Fixture): Promise<LintRun> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-rule-'));
  try {
    await writeProject(root, fixture);
    const reports = await runOxlint(root, ['--format=json']);
    if (fixture.fix !== true) return { reports, output: {} };
    await runOxlint(root, ['--fix', '--format=json']);
    const output: Record<string, string> = {};
    for (const path of Object.keys(fixture.files))
      output[path] = await readFile(join(root, path), 'utf8');
    return { reports, output };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeProject(root: string, fixture: Fixture): Promise<void> {
  const config = {
    plugins: [],
    categories: { correctness: 'off' },
    jsPlugins: [PLUGIN_PATH],
    rules: {
      [`loopfactory/${fixture.rule}`]: ['error', ...(fixture.options ?? [])],
    },
  };
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'fixture', private: true }),
    '.oxlintrc.json': JSON.stringify(config),
    ...fixture.extraFiles,
    ...fixture.files,
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

async function runOxlint(
  root: string,
  args: readonly string[],
): Promise<LintReport[]> {
  const result = await exec(
    [process.execPath, toolBin('oxlint', 'oxlint'), ...args],
    { cwd: root },
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error(`oxlint failed: ${result.stdout}${result.stderr}`);
  }
  const diagnostics =
    isRecord(parsed) && Array.isArray(parsed.diagnostics)
      ? parsed.diagnostics
      : [];
  return diagnostics.map(toReport).toSorted(compareReports);
}

function toReport(diagnostic: unknown): LintReport {
  const record = isRecord(diagnostic) ? diagnostic : {};
  const labels = Array.isArray(record.labels) ? record.labels : [];
  const first: unknown = labels[0];
  const span =
    isRecord(first) && isRecord(first.span) ? first.span : { line: 0 };
  return {
    file: String(record.filename),
    line: Number(span.line),
    column: Number(span.column),
    message: String(record.message),
  };
}

function compareReports(left: LintReport, right: LintReport): number {
  return (
    left.file.localeCompare(right.file) ||
    left.line - right.line ||
    left.column - right.column
  );
}

/** The files of `run` that got at least one report. */
export function reportedFiles(run: LintRun): string[] {
  return [...new Set(run.reports.map((report) => report.file))];
}

interface Fixture {
  /** The rule name without the `loopfactory/` prefix. */
  readonly rule: string;
  readonly options?: readonly unknown[];
  /** Files to lint, by path relative to the project root. */
  readonly files: Readonly<Record<string, string>>;
  /** Other files the project needs, such as a nested manifest. */
  readonly extraFiles?: Readonly<Record<string, string>>;
  readonly fix?: boolean;
}

interface LintRun {
  readonly reports: readonly LintReport[];
  /** The files after `--fix`, when the fixture asked for it. */
  readonly output: Readonly<Record<string, string>>;
}

interface LintReport {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}
