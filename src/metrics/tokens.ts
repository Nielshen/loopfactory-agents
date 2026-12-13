/**
 * Token counts from the usage fields of Claude Code session transcripts
 * (docs/plan/self-improvement.md, section 10): uncached input, cache writes,
 * cache reads and output per model reply, with the reply's day, working
 * directory, session, branch and agent type. Numbers and names only: no
 * prompt, no tool input, no output text leaves this module, and every name
 * passes `safeName` or `safeBranch`.
 *
 * Shape read (Claude Code, checked on 2026-12-03):
 * - an `assistant` line holds `message.id` and `message.usage` with
 *   `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`
 *   and `output_tokens`; a reply with several content blocks is written as
 *   several lines with the same `message.id` and the same usage, so a reply
 *   counts once;
 * - every line has `sessionId`, `cwd`, an ISO `timestamp` and `gitBranch`;
 * - a subagent's lines sit in `<session>/subagents/agent-<id>.jsonl` and
 *   carry `attributionAgent` (the agent type); `agent-<id>.meta.json` beside
 *   it holds `agentType` for older lines without it.
 *
 * Eval runs (a working directory under `loopfactory-eval-*`) are left out.
 */
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { EVAL_WORKSPACE, INVALID_NAME, safeName } from '../usage/transcript.ts';

/** The agent type of a top-level session. */
const MAIN_AGENT = 'main';
/** The branch of a reply whose line names none (or a detached `HEAD`). */
const UNKNOWN = 'unknown';

const ASSISTANT = '"type":"assistant"';
const BRANCH_PATTERN = /^[A-Za-z0-9][\w./-]{0,199}$/;
const TOKEN_LIKE = /(?=[A-Za-z0-9]*\d)(?:[A-Za-z0-9]{16,}|[0-9a-fA-F]{8,})/;
const SESSION_PREFIX = /^[0-9a-fA-F]{8}/;

/**
 * The token events of the given transcript files, each reply once (a resumed
 * session repeats earlier lines). A file that cannot be read counts nothing
 * and is reported as skipped, without its path.
 */
export async function scanTokens(files: readonly string[]): Promise<TokenScan> {
  const seen = new Set<string>();
  const events: TokenEvent[] = [];
  let skipped = 0;
  for (const file of files) {
    const found = await fileTokens(file).catch(() => undefined);
    if (found === undefined) {
      skipped += 1;
      continue;
    }
    for (const event of found) {
      if (seen.has(event.key)) continue;
      seen.add(event.key);
      events.push(event);
    }
  }
  return { events, skipped };
}

async function fileTokens(file: string): Promise<TokenEvent[]> {
  const agent = await fileAgent(file);
  const events: TokenEvent[] = [];
  const lines = createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    const event = lineTokens(line, agent);
    if (event !== undefined) events.push(event);
  }
  return events;
}

/**
 * The agent type of a subagent transcript from the `.meta.json` beside it;
 * undefined for a top-level transcript or when the file is missing.
 */
async function fileAgent(file: string): Promise<string | undefined> {
  if (basename(dirname(file)) !== 'subagents') return undefined;
  const meta = await readFile(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')
    .then((text): unknown => JSON.parse(text))
    .catch(() => undefined);
  return isObject(meta) && typeof meta.agentType === 'string'
    ? safeName(meta.agentType)
    : undefined;
}

/**
 * The token event of one transcript line; undefined for a line that is not
 * an `assistant` reply with a usage field, or that belongs to an eval run.
 * `fileAgent` is the agent type of the file the line came from, if known.
 */
export function lineTokens(
  line: string,
  fileAgent?: string,
): TokenEvent | undefined {
  if (!line.includes(ASSISTANT)) return undefined;
  const record = parseRecord(line);
  if (record?.type !== 'assistant' || !isObject(record.message))
    return undefined;
  const { usage, id } = record.message;
  const { cwd, sessionId, timestamp, uuid } = record;
  if (
    !isObject(usage) ||
    typeof cwd !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof timestamp !== 'string'
  )
    return undefined;
  const time = Date.parse(timestamp);
  if (Number.isNaN(time) || EVAL_WORKSPACE.test(cwd)) return undefined;
  const key =
    typeof id === 'string' ? id : typeof uuid === 'string' ? uuid : undefined;
  if (key === undefined) return undefined;
  return {
    key: `reply:${key}`,
    time,
    day: new Date(time).toISOString().slice(0, 10),
    cwd,
    session: sessionLabel(sessionId),
    branch: safeBranch(record.gitBranch),
    agent: agentOf(record, fileAgent),
    uncached: tokens(usage.input_tokens),
    cacheWrite: tokens(usage.cache_creation_input_tokens),
    cacheRead: tokens(usage.cache_read_input_tokens),
    output: tokens(usage.output_tokens),
  };
}

/**
 * A branch name of letters, digits, `.`, `_`, `/` and `-` that does not look
 * like a token; `UNKNOWN` without one (or for `HEAD`), else `INVALID_NAME`.
 */
export function safeBranch(branch: unknown): string {
  if (typeof branch !== 'string' || branch === '' || branch === 'HEAD')
    return UNKNOWN;
  return BRANCH_PATTERN.test(branch) &&
    !branch.includes('..') &&
    !TOKEN_LIKE.test(branch)
    ? branch
    : INVALID_NAME;
}

/** The first eight hex digits of a session id: enough to find it, nothing more. */
function sessionLabel(sessionId: string): string {
  return SESSION_PREFIX.exec(sessionId)?.[0].toLowerCase() ?? INVALID_NAME;
}

function agentOf(record: TranscriptRecord, fileAgent?: string): string {
  const { attributionAgent, isSidechain } = record;
  if (typeof attributionAgent === 'string' && attributionAgent !== '')
    return safeName(attributionAgent);
  if (fileAgent !== undefined) return fileAgent;
  return isSidechain === true ? 'subagent' : MAIN_AGENT;
}

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function parseRecord(line: string): TranscriptRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is TranscriptRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type TranscriptRecord = Record<string, unknown>;

/** The replies of a scan, and how many files could not be read. */
export interface TokenScan {
  events: TokenEvent[];
  skipped: number;
}

/** One model reply: its token counts and where it belongs. Names and numbers only. */
export interface TokenEvent {
  /** Dedupe key: the reply's message id, else the line's uuid. */
  key: string;
  /** Milliseconds since the epoch. */
  time: number;
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  cwd: string;
  /** The first eight hex digits of the session id. */
  session: string;
  branch: string;
  agent: string;
  uncached: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}
