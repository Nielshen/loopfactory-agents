/**
 * The one reader of Claude Code session transcripts (docs/plan/self-improvement.md, section 10). It
 * turns a transcript line into usage events that carry names, a day, a
 * working directory and a dedupe key, and nothing else: no prompt, no tool
 * input text, no output. Every name passes `safeName`, so free text, a path
 * or a token cannot leak through a malformed field.
 *
 * Shape read (Claude Code, checked on 2026-12-02):
 * - an `assistant` line holds `message.content[]` blocks; a `tool_use` block
 *   has `id`, `name` and `input` (`Skill`: `input.skill`; `Agent` or the
 *   older `Task`: `input.subagent_type`; `Bash`: `input.command`;
 *   `mcp__<server>__<tool>` by name);
 * - a `user` line whose `message.content` starts with `<command-message>` or
 *   `<command-name>` is a slash command typed by the user;
 * - every `user` and `assistant` line has `uuid`, `sessionId`, `cwd` and an
 *   ISO `timestamp`; each counts its session on its day, with or without a
 *   use. `isMeta` lines (expanded skill text) count no use.
 *
 * Sessions of eval runs (`loopfactory eval`, a working directory under a
 * `loopfactory-eval-*` folder) are left out: they are test runs, not use.
 */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { cliVerbs } from './cli-verbs.ts';

export const KINDS = [
  'skill',
  'agent',
  'command',
  'mcp',
  'cli',
  'session',
] as const;

/** What `safeName` puts in place of a name that is not a plain identifier. */
export const INVALID_NAME = '(invalid name)';

/** An optional leading `/` (a command), then letters, digits, `_`, `:` and `-`. */
const NAME_PATTERN = /^\/?[A-Za-z0-9][\w:-]{0,99}$/;
/** A run that looks like a token, key or id: long and alphanumeric, or hex, with a digit. */
const TOKEN_LIKE = /(?=[A-Za-z0-9]*\d)(?:[A-Za-z0-9]{16,}|[0-9a-fA-F]{8,})/;
export const EVAL_WORKSPACE = /(?:^|\/)loopfactory-eval-[^/]*(?:\/|$)/;
const COMMAND_START = /^\s*<command-(?:message|name)>/;
const COMMAND_NAME = /<command-name>\s*([^<\s]+)\s*<\/command-name>/;
const LINE_TYPES = ['"type":"assistant"', '"type":"user"'];
const DEFAULT_AGENT = 'general-purpose';

/**
 * Every transcript file under `dir`, subagent transcripts in
 * `<session>/subagents/` included, modified at or after `since` (ms).
 */
export async function transcriptFiles(
  dir: string,
  since: number,
): Promise<FileList> {
  const entries = await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(entry.parentPath, entry.name));
  let skipped = 0;
  const recent = await Promise.all(
    files.map(async (file) => {
      const info = await stat(file).catch(() => undefined);
      if (info === undefined) skipped += 1;
      return info !== undefined && info.mtimeMs >= since ? file : undefined;
    }),
  );
  return {
    files: recent.filter((file) => file !== undefined).toSorted(),
    skipped,
  };
}

/**
 * The usage events of the given transcript files, each tool call, command
 * and session day once (a resumed session repeats earlier lines). A file
 * that cannot be read counts nothing and is reported as skipped, without
 * its path.
 */
export async function scanTranscripts(
  files: readonly string[],
  scriptsFor: ScriptsFor = noScripts,
): Promise<Scan> {
  const seen = new Set<string>();
  const events: UsageEvent[] = [];
  let skipped = 0;
  for (const file of files) {
    const found = await fileEvents(file, scriptsFor).catch(() => undefined);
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

async function fileEvents(
  file: string,
  scriptsFor: ScriptsFor,
): Promise<UsageEvent[]> {
  const events: UsageEvent[] = [];
  const lines = createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  });
  for await (const line of lines) events.push(...lineEvents(line, scriptsFor));
  return events;
}

/**
 * The usage events of one transcript line: its uses and its session day;
 * none for a line that does not parse or is not a `user` or `assistant` line.
 */
export function lineEvents(
  line: string,
  scriptsFor: ScriptsFor = noScripts,
): UsageEvent[] {
  if (!LINE_TYPES.some((type) => line.includes(type))) return [];
  const record = parseRecord(line);
  if (record === undefined) return [];
  if (record.type !== 'assistant' && record.type !== 'user') return [];
  const context = lineContext(record);
  if (context === undefined || EVAL_WORKSPACE.test(context.cwd)) return [];
  const uses = lineUses(record, () => scriptsFor(context.cwd));
  const session = {
    kind: 'session' as const,
    item: 'sessions',
    key: `session:${context.sessionId}:${context.day}:${context.cwd}`,
  };
  return [...uses, session].map((use) => ({
    ...use,
    day: context.day,
    cwd: context.cwd,
  }));
}

function lineUses(
  record: TranscriptRecord,
  scripts: () => ReadonlyMap<string, string>,
): Use[] {
  if (record.isMeta === true) return [];
  return record.type === 'assistant'
    ? toolUses(record.message, scripts)
    : commandUses(record);
}

function noScripts(): ReadonlyMap<string, string> {
  return new Map();
}

function parseRecord(line: string): TranscriptRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function lineContext(record: TranscriptRecord): LineContext | undefined {
  const { cwd, sessionId, timestamp, uuid } = record;
  if (
    typeof cwd !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof timestamp !== 'string' ||
    typeof uuid !== 'string'
  )
    return undefined;
  const day = utcDay(timestamp);
  return day === undefined ? undefined : { cwd, sessionId, uuid, day };
}

/** The UTC day of an ISO timestamp, with or without an offset. */
function utcDay(timestamp: string): string | undefined {
  const time = Date.parse(timestamp);
  return Number.isNaN(time)
    ? undefined
    : new Date(time).toISOString().slice(0, 10);
}

function toolUses(
  message: unknown,
  scripts: () => ReadonlyMap<string, string>,
): Use[] {
  if (!isObject(message) || !Array.isArray(message.content)) return [];
  const uses: Use[] = [];
  for (const block of message.content) {
    if (!isObject(block) || block.type !== 'tool_use') continue;
    const { id, name, input } = block;
    if (typeof id !== 'string' || typeof name !== 'string') continue;
    for (const use of toolUse(name, isObject(input) ? input : {}, scripts))
      uses.push({ ...use, key: `tool:${id}` });
  }
  return uses;
}

function toolUse(
  name: string,
  input: TranscriptRecord,
  scripts: () => ReadonlyMap<string, string>,
): RawUse[] {
  if (name === 'Skill' && typeof input.skill === 'string')
    return [{ kind: 'skill', item: safeName(input.skill) }];
  if (name === 'Agent' || name === 'Task')
    return [{ kind: 'agent', item: agentType(input.subagent_type) }];
  if (name.startsWith('mcp__')) return [{ kind: 'mcp', item: safeName(name) }];
  if (name === 'Bash' && typeof input.command === 'string')
    return cliVerbs(input.command, scripts()).map((verb) => ({
      kind: 'cli',
      item: verb,
    }));
  return [];
}

function agentType(type: unknown): string {
  return typeof type === 'string' && type !== ''
    ? safeName(type)
    : DEFAULT_AGENT;
}

function commandUses(record: TranscriptRecord): Use[] {
  if (record.type !== 'user' || typeof record.uuid !== 'string') return [];
  const text = firstText(record.message);
  if (text === undefined || !COMMAND_START.test(text)) return [];
  const name = COMMAND_NAME.exec(text)?.[1];
  if (name === undefined) return [];
  return [
    { kind: 'command', item: safeName(name), key: `command:${record.uuid}` },
  ];
}

/**
 * `name` when it is a plain identifier (an optional leading `/`, then
 * letters, digits, `_`, `:` and `-`, no dot, no inner slash) that does not
 * look like a token or id; else `INVALID_NAME`.
 */
export function safeName(name: string): string {
  return NAME_PATTERN.test(name) && !TOKEN_LIKE.test(name)
    ? name
    : INVALID_NAME;
}

function firstText(message: unknown): string | undefined {
  if (!isObject(message)) return undefined;
  const { content } = message;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const first: unknown = content[0];
  return isObject(first) && typeof first.text === 'string'
    ? first.text
    : undefined;
}

function isObject(value: unknown): value is TranscriptRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type TranscriptRecord = Record<string, unknown>;

/** Transcript files, and how many could not be looked at. */
export interface FileList {
  files: string[];
  skipped: number;
}

/** The events of a scan, and how many files could not be read. */
export interface Scan {
  events: UsageEvent[];
  skipped: number;
}

/** One counted use: a name of a kind, on a day, in a working directory. */
export interface UsageEvent {
  kind: Kind;
  item: string;
  day: string;
  cwd: string;
  /** Dedupe key: the tool call's id, the command line's uuid, or session and day. */
  key: string;
}

/** The `package.json` scripts that run a verb, by script name, for a working directory. */
export type ScriptsFor = (cwd: string) => ReadonlyMap<string, string>;

interface LineContext {
  cwd: string;
  sessionId: string;
  uuid: string;
  day: string;
}

interface Use extends RawUse {
  key: string;
}

interface RawUse {
  kind: Kind;
  item: string;
}

export type Kind = (typeof KINDS)[number];
