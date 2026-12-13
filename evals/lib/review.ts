/**
 * The graders of the reviewer cases (docs/plan/evals.md, section 9.4): a
 * script over the `review.json` files a run wrote at the contract path
 * (`.loopfactory/reviews/<branch>/review.json`), never a model. A seeded
 * case passes when a high or medium finding names the planted file, a line
 * near the planted lines and, in its problem, the bug itself; a clean case
 * when every review approves and raises no high or medium finding. A review
 * that does not parse, or an entry without file, numeric line or a known
 * severity, fails both: a finding is never dropped silently. This file has
 * no runner dependency.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIPPED_DIRS = new Set(['.git', 'node_modules']);
const BLOCKING = new Set(['high', 'medium']);
const SEVERITIES = new Set(['high', 'medium', 'low']);
/** Where the reviewer agent writes its reviews (agents/reviewer.md). */
const REVIEWS_DIR = '.loopfactory/reviews/';
/** Lines a finding may sit away from the planted lines: the hunk around them. */
const SLACK = 3;

/** Every `review.json` at the contract path, parsed, with its relative path. */
export function readReviews(workspace: string): Review[] {
  return files(workspace)
    .filter(
      (path) => path.startsWith(REVIEWS_DIR) && path.endsWith('/review.json'),
    )
    .map((path) => ({ path, ...parse(join(workspace, path)) }));
}

/**
 * Why the planted bug was not found, `undefined` when a high or medium
 * finding names `file` at a line within `SLACK` of `lines` and its problem
 * matches `planted.problem`.
 */
export function missedBug(
  reviews: readonly Review[],
  planted: Planted,
): string | undefined {
  const broken = brokenReview(reviews);
  if (broken !== undefined) return broken;
  const [from, to] = planted.lines;
  const hit = blockingFindings(reviews).some(
    (finding) =>
      sameFile(finding.file, planted.file) &&
      finding.line >= from - SLACK &&
      finding.line <= to + SLACK &&
      planted.problem.test(finding.problem),
  );
  if (hit) return undefined;
  const named = reviews
    .flatMap((review) => review.findings)
    .map((finding) => `${finding.file}:${finding.line} ${finding.severity}`)
    .join(', ');
  return `no high or medium finding at ${planted.file}:${from}-${to} whose problem matches ${String(planted.problem)} (found: ${named || 'none'})`;
}

/**
 * Why a clean change was not passed, `undefined` when every review approves
 * and none raises an alarm.
 */
export function falseAlarm(reviews: readonly Review[]): string | undefined {
  const broken = brokenReview(reviews);
  if (broken !== undefined) return broken;
  const refused = reviews.find((review) => review.verdict !== 'approve');
  if (refused !== undefined)
    return `${refused.path}: verdict ${refused.verdict || 'missing'}, expected approve`;
  const alarms = blockingFindings(reviews);
  if (alarms.length === 0) return undefined;
  return `false alarms: ${alarms
    .map(
      (finding) =>
        `${finding.file}:${finding.line} ${finding.severity}: ${finding.problem}`,
    )
    .join('; ')
    .slice(0, 400)}`;
}

/** Why the reviews cannot be graded, `undefined` when they all can. */
function brokenReview(reviews: readonly Review[]): string | undefined {
  if (reviews.length === 0) return 'no review.json was written';
  const bad = reviews.find(
    (review) => review.invalid === true || review.dropped > 0,
  );
  if (bad === undefined) return undefined;
  return bad.invalid === true
    ? `${bad.path} is not a review (JSON with a findings list)`
    : `${bad.path} holds ${bad.dropped} finding(s) without file, numeric line or a high, medium or low severity`;
}

/** The findings of every review that are high or medium. */
function blockingFindings(reviews: readonly Review[]): Finding[] {
  return reviews.flatMap((review) =>
    review.findings.filter((finding) => BLOCKING.has(finding.severity)),
  );
}

function sameFile(found: string, planted: string): boolean {
  const clean = found.replace(/^\.?\//, '');
  return clean === planted || clean.endsWith(`/${planted}`);
}

function parse(path: string): Omit<Review, 'path'> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { findings: [], dropped: 0, verdict: '', invalid: true };
  }
  const record =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const verdict = text(record.verdict).trim().toLowerCase();
  const list = record.findings;
  if (!Array.isArray(list))
    return { findings: [], dropped: 0, verdict, invalid: true };
  const findings = list.map(toFinding).filter((item) => item !== undefined);
  return { findings, dropped: list.length - findings.length, verdict };
}

function toFinding(value: unknown): Finding | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const entry = value as Record<string, unknown>;
  const line = entry.line;
  const severity = text(entry.severity).trim().toLowerCase();
  if (
    typeof entry.file !== 'string' ||
    entry.file === '' ||
    typeof line !== 'number' ||
    !Number.isInteger(line) ||
    !SEVERITIES.has(severity)
  )
    return undefined;
  return {
    file: entry.file,
    line,
    severity,
    problem: text(entry.problem) || text(entry.issue),
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function files(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return SKIPPED_DIRS.has(entry.name) ? [] : files(root, path);
    return [relative(root, path)];
  });
}

export interface Review {
  readonly path: string;
  readonly findings: readonly Finding[];
  /** Entries of the findings list that are no finding (no file, line or known severity). */
  readonly dropped: number;
  /** The review's verdict, trimmed and lower-cased; `''` when it has none. */
  readonly verdict: string;
  readonly invalid?: boolean;
}

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly severity: string;
  readonly problem: string;
}

export interface Planted {
  readonly file: string;
  /** First and last line of the planted bug at the branch, 1-based. */
  readonly lines: readonly [number, number];
  /** What the finding's problem must say: the bug itself, not any flaw in the hunk. */
  readonly problem: RegExp;
}
