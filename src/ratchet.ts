/**
 * `loopfactory ratchet` (docs/plan/build/step-13-quality-tools.md): numbers
 * that may only rise. The file-length ratchet of the predecessor is Oxlint's
 * `max-lines` plus the lint baseline (docs/plan/coding-standards.md, 4.3), so
 * this verb holds the coverage ratchet only.
 *
 *   loopfactory ratchet coverage [<lcov path>]
 *
 * Reads the `lcov` report a test run with `--coverage-reporter=lcov` writes
 * (default `coverage/lcov.info`) and compares the line coverage of every file
 * in the `ratchets.coverage` section of `harness.config.ts` with its minimum
 * there (percent, at most one decimal). A minimum starts at what was measured
 * and is only ever raised; the measured value is rounded down.
 *
 * Exit codes: 0 every file at or above its minimum; 1 a file below its
 * minimum or missing from the report; 2 usage error, or the report or the
 * minimums are missing or unusable.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Io } from './check.ts';
import { isRecord } from './check/shared.ts';
import { configSection } from './harness-config.ts';
import { gitIn, repoTop } from './quality/git.ts';
import type { Env } from './quality/git.ts';

const USAGE = 'usage: loopfactory ratchet coverage [<lcov path>]';
const DEFAULT_LCOV_PATH = 'coverage/lcov.info';

export async function ratchet(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const [kind, ...rest] = args;
  if (kind !== 'coverage' || rest.length > 1 || rest[0]?.startsWith('-')) {
    io.error(USAGE);
    return 2;
  }
  const lcovPath = rest[0] ?? DEFAULT_LCOV_PATH;
  const root = await repoTop(gitIn(cwd, env)).catch(() => cwd);
  let minimums: unknown;
  try {
    const section = await configSection(root, 'ratchets');
    minimums = isRecord(section) ? section.coverage : undefined;
  } catch (error) {
    io.error(`ratchet: ${errorText(error)}`);
    return 2;
  }
  const run = coverageRatchet({
    lcovText: await readText(resolve(cwd, lcovPath)),
    lcovPath,
    minimums,
    root,
  });
  for (const line of run.stdout) io.log(line);
  for (const line of run.stderr) io.error(line);
  return run.exitCode;
}

/** Compares every file of the minimums with the report. */
export function coverageRatchet(input: CoverageInput): RatchetRun {
  const stdout: string[] = [];
  let report: Map<string, LineHits>;
  let minimums: Map<string, number>;
  try {
    minimums = parseMinimums(input.minimums);
    if (input.lcovText === undefined)
      throw new CoverageInputError(
        `no coverage report at ${input.lcovPath}; run the tests with --coverage --coverage-reporter=lcov`,
      );
    report = usableReport(input.lcovText, input.lcovPath);
  } catch (error) {
    if (!(error instanceof CoverageInputError)) throw error;
    return { exitCode: 2, stdout, stderr: [`ratchet: ${error.message}`] };
  }
  const failing: string[] = [];
  for (const [path, minimum] of minimums) {
    const coverage = coverageOf(report, path, input.root);
    if (coverage === undefined) {
      stdout.push(`FAIL ${path}: not in the coverage report`);
      failing.push(path);
      continue;
    }
    const measured = Math.floor((coverage.hit * 1000) / coverage.found);
    const ok = measured >= minimum;
    stdout.push(
      `${ok ? 'ok  ' : 'FAIL'} ${path}: ${percent(measured)} (${String(coverage.hit)}/${String(coverage.found)} lines, minimum ${percent(minimum)})`,
    );
    if (!ok) failing.push(path);
  }
  if (failing.length === 0) return { exitCode: 0, stdout, stderr: [] };
  return {
    exitCode: 1,
    stdout,
    stderr: [
      `ratchet: below the minimum or missing from the report: ${failing.join(', ')}`,
    ],
  };
}

function usableReport(text: string, path: string): Map<string, LineHits> {
  try {
    return parseLcov(text);
  } catch (error) {
    if (!(error instanceof CoverageInputError)) throw error;
    throw new CoverageInputError(
      `${path} is not a usable lcov report: ${error.message}`,
      { cause: error },
    );
  }
}

/**
 * The minimums by repository path, in tenths of a percent. Throws a
 * `CoverageInputError` unless the value is a non-empty object of percentages
 * from 0 to 100 with at most one decimal.
 */
export function parseMinimums(value: unknown): Map<string, number> {
  if (!isRecord(value))
    throw new CoverageInputError(
      'harness.config.ts needs ratchets.coverage: an object of path to percent',
    );
  const minimums = new Map<string, number>();
  for (const [path, percentValue] of Object.entries(value)) {
    const tenths = tenthsOfPercent(percentValue);
    if (tenths === undefined)
      throw new CoverageInputError(
        `the minimum of ${path} must be a percent from 0 to 100 with at most one decimal, got ${JSON.stringify(percentValue)}`,
      );
    minimums.set(normalizePath(path), tenths);
  }
  if (minimums.size === 0)
    throw new CoverageInputError('ratchets.coverage names no file');
  return minimums;
}

/**
 * The line hits of every source file in an `lcov` report. Records of the
 * same file are merged, a line keeping its highest count. Throws a
 * `CoverageInputError` naming the line that is not `lcov`.
 */
export function parseLcov(text: string): Map<string, LineHits> {
  const files = new Map<string, LineHits>();
  let current: LineHits | undefined;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    const where = `line ${String(index + 1)}`;
    if (line === '') continue;
    if (line === 'end_of_record') {
      if (current === undefined)
        throw new CoverageInputError(
          `${where}: end_of_record outside a record`,
        );
      current = undefined;
      continue;
    }
    const field = /^([A-Z]+):(.*)$/.exec(line);
    if (field === null)
      throw new CoverageInputError(`${where}: not an lcov line: ${line}`);
    const [, key = '', value = ''] = field;
    if (key === 'TN' || key === 'VER') continue;
    if (key === 'SF') {
      if (current !== undefined)
        throw new CoverageInputError(`${where}: SF before end_of_record`);
      const path = normalizePath(value.trim());
      if (path === '') throw new CoverageInputError(`${where}: empty SF`);
      current = files.get(path) ?? new Map<number, number>();
      files.set(path, current);
      continue;
    }
    if (current === undefined)
      throw new CoverageInputError(`${where}: ${key} outside a record`);
    if (key !== 'DA') continue;
    const hits = /^(\d+),(\d+)(?:,.*)?$/.exec(value);
    if (hits === null)
      throw new CoverageInputError(`${where}: malformed DA: ${line}`);
    const lineNumber = Number(hits[1]);
    current.set(
      lineNumber,
      Math.max(current.get(lineNumber) ?? 0, Number(hits[2])),
    );
  }
  if (current !== undefined)
    throw new CoverageInputError('the last record has no end_of_record');
  if (files.size === 0)
    throw new CoverageInputError('the report names no source file (no SF)');
  return files;
}

/**
 * The line coverage of one repository path in a report, whether the report
 * names it relative to the repository root or absolute under `root`;
 * undefined when no record matches or it has no lines. A file elsewhere whose
 * path only ends the same never matches.
 */
export function coverageOf(
  report: ReadonlyMap<string, LineHits>,
  path: string,
  root?: string,
): FileCoverage | undefined {
  const target = normalizePath(path);
  const absolute =
    root === undefined
      ? undefined
      : `${normalizePath(root).replace(/\/+$/, '')}/${target}`;
  const merged = new Map<number, number>();
  let matched = false;
  for (const [source, hits] of report) {
    if (source !== target && source !== absolute) continue;
    matched = true;
    for (const [line, count] of hits)
      merged.set(line, Math.max(merged.get(line) ?? 0, count));
  }
  if (!matched || merged.size === 0) return undefined;
  let hit = 0;
  for (const count of merged.values()) if (count > 0) hit += 1;
  return { found: merged.size, hit };
}

/** A percent from 0 to 100 with at most one decimal, in tenths; undefined otherwise. */
export function tenthsOfPercent(value: unknown): number | undefined {
  const tenths = typeof value === 'number' ? value * 10 : Number.NaN;
  const rounded = Math.round(tenths);
  if (
    !Number.isFinite(tenths) ||
    Math.abs(tenths - rounded) > 1e-9 ||
    rounded < 0 ||
    rounded > 1000
  )
    return undefined;
  return rounded;
}

/** A path with `/` and without a leading `./`. */
export function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
}

export function percent(tenths: number): string {
  return `${(tenths / 10).toFixed(1)}%`;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** An unusable report or minimums; the ratchet cannot decide. */
export class CoverageInputError extends Error {}

/** Hits per line number of one source file, merged over its records. */
export type LineHits = Map<number, number>;

export interface FileCoverage {
  readonly found: number;
  readonly hit: number;
}

export interface CoverageInput {
  /** The `lcov` text; undefined when there is no report file. */
  readonly lcovText: string | undefined;
  /** Where the report was looked for, for the messages. */
  readonly lcovPath: string;
  /** The `ratchets.coverage` section as the config holds it. */
  readonly minimums: unknown;
  /** The repository root, for a report that names files by absolute path. */
  readonly root?: string;
}

export interface RatchetRun {
  readonly exitCode: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}
