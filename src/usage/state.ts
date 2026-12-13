/**
 * The usage counts file (docs/plan/self-improvement.md, section 10): daily counts per repo, kind and
 * item, appended on each run, so numbers survive when old transcripts are
 * deleted. It lives in the user's state directory, outside every repo, and
 * holds names and numbers only.
 *
 * A day's count can only grow while its transcripts exist, and a later run
 * may see fewer when some were deleted; so the file is append-only and the
 * largest count recorded for a key wins. A completed UTC day that a run saw
 * in full is closed with a `{"closed":"<day>"}` line: later runs never count
 * it again, so a repo folder that has since gone cannot recount its days
 * under another repo name.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { KINDS } from './transcript.ts';
import type { Kind } from './transcript.ts';

const FILE_NAME = 'usage.jsonl';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `$LOOPFACTORY_STATE_DIR/usage.jsonl`, else
 * `$XDG_STATE_HOME/loopfactory/usage.jsonl`, else
 * `~/.local/state/loopfactory/usage.jsonl`.
 */
export function statePath(env: Record<string, string | undefined>): string {
  const own = env.LOOPFACTORY_STATE_DIR;
  if (own !== undefined && own !== '') return join(own, FILE_NAME);
  const xdg = env.XDG_STATE_HOME;
  const base =
    xdg !== undefined && xdg !== ''
      ? xdg
      : join(env.HOME ?? homedir(), '.local', 'state');
  return join(base, 'loopfactory', FILE_NAME);
}

/** The recorded counts, the largest per key, and the closed days; an absent file is empty. */
export async function readState(path: string): Promise<State> {
  const counts: Counts = new Map();
  const closed = new Set<string>();
  const text = await readFile(path, 'utf8').catch(() => '');
  for (const line of text.split('\n')) {
    const value = parseLine(line);
    if (isEntry(value)) raise(counts, value);
    else if (isClosed(value)) closed.add(value.closed);
  }
  return { counts, closed };
}

/**
 * Appends every count of `fresh` that is above the recorded one, on a day
 * that is not closed, then closes `close`; returns the merged state.
 */
export async function recordState(
  path: string,
  recorded: State,
  fresh: Counts,
  close: readonly string[] = [],
): Promise<State> {
  const counts: Counts = new Map(recorded.counts);
  const closed = new Set(recorded.closed);
  const lines: string[] = [];
  for (const [key, entry] of fresh) {
    if (closed.has(entry.day)) continue;
    if (entry.count <= (counts.get(key)?.count ?? 0)) continue;
    counts.set(key, entry);
    lines.push(JSON.stringify(entry));
  }
  for (const day of close) {
    if (closed.has(day) || !DAY.test(day)) continue;
    closed.add(day);
    lines.push(JSON.stringify({ closed: day }));
  }
  if (lines.length > 0) {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${lines.join('\n')}\n`);
  }
  return { counts, closed };
}

/** Adds one to the count of a day, repo, kind and item. */
export function count(
  counts: Counts,
  day: string,
  repo: string,
  kind: Kind,
  item: string,
): void {
  const key = countKey({ day, repo, kind, item });
  const known = counts.get(key);
  counts.set(key, { day, repo, kind, item, count: (known?.count ?? 0) + 1 });
}

function parseLine(line: string): unknown {
  if (line.trim() === '') return undefined;
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

function isEntry(value: unknown): value is CountEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<Record<keyof CountEntry, unknown>>;
  return (
    typeof entry.day === 'string' &&
    DAY.test(entry.day) &&
    typeof entry.repo === 'string' &&
    KINDS.some((kind) => kind === entry.kind) &&
    typeof entry.item === 'string' &&
    typeof entry.count === 'number' &&
    Number.isInteger(entry.count) &&
    entry.count > 0
  );
}

function isClosed(value: unknown): value is { closed: string } {
  if (typeof value !== 'object' || value === null) return false;
  const { closed } = value as { closed?: unknown };
  return typeof closed === 'string' && DAY.test(closed);
}

function raise(counts: Counts, entry: CountEntry): void {
  const key = countKey(entry);
  if (entry.count > (counts.get(key)?.count ?? 0)) counts.set(key, entry);
}

function countKey(entry: Omit<CountEntry, 'count'>): string {
  return JSON.stringify([entry.day, entry.repo, entry.kind, entry.item]);
}

/** The counts file read back: counts and the days closed for good. */
export interface State {
  counts: Counts;
  closed: Set<string>;
}

export type Counts = Map<string, CountEntry>;

/** One line of the counts file. */
export interface CountEntry {
  day: string;
  repo: string;
  kind: Kind;
  item: string;
  count: number;
}
