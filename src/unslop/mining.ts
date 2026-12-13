/**
 * Session mining for `loopfactory unslop` (docs/plan/self-improvement.md, section 10): repeated
 * owner corrections and inefficiency loops in the Claude Code transcripts on
 * this machine, aggregated into patterns with counts.
 *
 * - **correction**: an owner message that restates an earlier instruction
 *   ("I said", "as I said", "how many times", "hab doch gesagt", "schon
 *   wieder", "wie gesagt"), asks to revert, or is the first message after an
 *   interrupt or after the agent reverted something; grouped by two
 *   neighbouring content words that recur in corrections of several
 *   sessions. Ordinary negations ("not", "never", "nicht", "immer") are no
 *   correction.
 * - **revert**: the agent ran `git revert`, `git restore`, `git checkout --`
 *   or `git reset --hard`, or the owner asked to revert or undo.
 * - **retry**: a command that failed was run again unchanged, with no edit
 *   in between (red, edit, green is no retry).
 * - **reread**: the same part of one file (path, offset, limit) read 5
 *   times or more in a session, with no edit of it in between.
 * - **wait**: a tool call whose result came 5 minutes or more after it;
 *   subagents and calls the owner had to approve are left out.
 *
 * A pattern counts when it shows up in at least two sessions. Transcript
 * text never leaves this module: a pattern carries a short name (two
 * content words; a known tool with its subcommand such as `bun test`, else
 * `other command`; a built-in tool name, else `mcp tool` or `other tool`;
 * a file only as an alias such as `md file 1`) and counts. Owner messages
 * are the typed prompts of the main session, never a subagent's prompt, a
 * compaction summary or a system message; eval runs are left out.
 */
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { EVAL_WORKSPACE } from '../usage/transcript.ts';

const MIN_SESSIONS = 2;
/** Patterns shown per kind, most sessions first. */
const MAX_PER_KIND = 8;
const REREAD_LIMIT = 5;
const WAIT_MS = 5 * 60_000;
/** A word in more than this share of all owner messages says nothing about one instruction. */
const COMMON_SHARE = 0.03;
/** Below this many owner messages no word counts as common. */
const COMMON_FROM = 100;
/** The owner restating an instruction: phrases, never single negations. */
const RESTATEMENT =
  /(?:^|[^\p{L}])(?:i (?:already )?(?:said|told you|asked you)|as i (?:said|told you)|like i said|how many times|once again|hab(?:e)?(?: ich| es)?(?: dir| euch)?(?: doch)?(?: schon)? gesagt|ich hatte (?:doch )?(?:schon )?gesagt|schon wieder|wie (?:schon )?gesagt|zum (?:zweiten|dritten|x-ten) mal)(?=$|[^\p{L}])/iu;
const REVERT_ASK =
  /(?:^|[^\p{L}])(?:revert|undo|roll back|rückgängig|zurücksetzen)(?=$|[^\p{L}])/iu;
const REVERT_RUN =
  /\bgit\s+(?:revert|restore(?!\s+--staged)|checkout\s+--|reset\s+--hard)(?=\s|$)/;
/** Programs named in a pattern; their second word is a subcommand, not an argument. */
const KNOWN_PROGRAMS = new Set(
  'bun bunx npm npx pnpm yarn git gh docker container kubectl cargo go uv pip loopfactory'.split(
    ' ',
  ),
);
/** Tools whose wait is the owner's or a subagent's, not a loop. */
const NOT_WAITS = new Set(['AskUserQuestion', 'ExitPlanMode', 'Agent', 'Task']);
/** Tools that change files: a command run again after one is no retry. */
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const BUILT_IN_TOOL = /^[A-Z][A-Za-z]{1,30}$/;
const EXTENSION = /\.([a-z0-9]{1,5})$/i;
const WORD = /\p{L}+/gu;
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._@+-]{0,59}$/u;
const TOKEN_LIKE = /(?=[A-Za-z0-9]*\d)(?:[A-Za-z0-9]{16,}|[0-9a-fA-F]{8,})/;
const STOPWORDS = new Set(
  (
    'this that with from have what when then them they will would could should there their ' +
    'here your about into just like make sure only also more some than which where while ' +
    'been were does done each other these those very much over under after before again ' +
    'always never instead remember stop wrong said told please thanks okay dass eine einen ' +
    'einem einer nicht noch auch aber oder wenn dann mach machen bitte schon wieder immer ' +
    'niemals stattdessen gesagt habe haben sind wird werden kann soll sollte muss nach ' +
    'beim über unter vorher danach jetzt hier dort diese dieser dieses alle alles keine ' +
    'doch genau einfach wirklich nochmal macht sinn vllt vielleicht weil achja eher müssen ' +
    'würde würden wurde können könnte denk denke mehr grad gerade passt ganz verstehe wieso ' +
    'warum trotzdem funktioniert fest halte besser fast satz also mal ich du wir sie ihr ' +
    'mein dein unser euer sein ihre ihren damit dafür dazu davon darauf darunter etwas ' +
    'viel viele wenig gibt geht gehen ging kommt kommen sehe sehen siehe sagen sage ' +
    'want need think know thing things maybe actually really still something because ' +
    'should make made good well yeah right look looks seems same even every'
  ).split(' '),
);

/** The patterns of the given transcript files, and how many could not be read. */
export async function mineTranscripts(
  files: readonly string[],
  options: MineOptions,
): Promise<Mined> {
  const sessions = new Map<string, SessionSignals>();
  let skipped = 0;
  for (const file of files) {
    const read = await streamFile(file, sessions, options).then(
      () => true,
      () => false,
    );
    if (!read) skipped += 1;
  }
  return {
    patterns: patterns([...sessions.values()]),
    sessions: sessions.size,
    skipped,
  };
}

/** Folds transcript lines into per-session signals (exported for tests). */
export function collect(
  lines: readonly string[],
  sessions: Map<string, SessionSignals>,
  options: MineOptions,
): void {
  for (const line of lines) collectLine(line, sessions, options);
}

/**
 * The patterns that show up in at least `MIN_SESSIONS` sessions, most
 * sessions first, at most `MAX_PER_KIND` of each kind.
 */
export function patterns(sessions: readonly SessionSignals[]): Pattern[] {
  return [
    correctionPatterns(sessions),
    tallyPatterns(sessions, 'revert', (session) => session.reverts),
    tallyPatterns(sessions, 'retry', (session) => session.retries),
    tallyPatterns(sessions, 'reread', rereads).map((pattern, rank) => ({
      ...pattern,
      name: fileAlias(pattern.name, rank),
    })),
    tallyPatterns(sessions, 'wait', (session) => session.waits),
  ].flatMap((found) => found.slice(0, MAX_PER_KIND));
}

/** One line per pattern: kind, name, occurrences, sessions, days. Names and numbers only. */
export function patternLines(found: readonly Pattern[]): string[] {
  if (found.length === 0) return ['  (none)'];
  return found.map(
    (pattern) =>
      `  ${pattern.kind.padEnd(10)} ${pattern.name.padEnd(32)} ${pattern.occurrences} times in ${pattern.sessions} sessions on ${pattern.days} days`,
  );
}

/** Reads a transcript line by line, never whole. */
async function streamFile(
  file: string,
  sessions: Map<string, SessionSignals>,
  options: MineOptions,
): Promise<void> {
  const reader = createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  });
  for await (const line of reader) collectLine(line, sessions, options);
}

function collectLine(
  line: string,
  sessions: Map<string, SessionSignals>,
  options: MineOptions,
): void {
  const record = parse(line);
  if (record === undefined) return;
  const { cwd, sessionId, timestamp } = record;
  if (
    typeof cwd !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof timestamp !== 'string' ||
    EVAL_WORKSPACE.test(cwd)
  )
    return;
  const time = Date.parse(timestamp);
  if (Number.isNaN(time) || time < options.since) return;
  if (options.keep !== undefined && !options.keep(cwd)) return;
  const session = sessionOf(sessions, sessionId);
  session.days.add(new Date(time).toISOString().slice(0, 10));
  if (record.type === 'assistant') assistantLine(record, session, time);
  else if (record.type === 'user') userLine(record, session, time);
}

function parse(line: string): TranscriptRecord | undefined {
  if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"'))
    return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function sessionOf(
  sessions: Map<string, SessionSignals>,
  id: string,
): SessionSignals {
  const known = sessions.get(id);
  if (known !== undefined) return known;
  const fresh: SessionSignals = {
    days: new Set(),
    owner: [],
    reverts: new Map(),
    retries: new Map(),
    reads: new Map(),
    waits: new Map(),
    pending: new Map(),
    commands: new Map(),
    interrupted: false,
    reverted: false,
  };
  sessions.set(id, fresh);
  return fresh;
}

function assistantLine(
  record: TranscriptRecord,
  session: SessionSignals,
  time: number,
): void {
  for (const block of blocks(record.message)) {
    if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
    const name = typeof block.name === 'string' ? block.name : '';
    const input = isObject(block.input) ? block.input : {};
    const command =
      name === 'Bash' && typeof input.command === 'string'
        ? input.command
        : undefined;
    const path =
      typeof input.file_path === 'string' ? input.file_path : undefined;
    session.pending.set(block.id, { tool: name, command, time });
    if (command !== undefined && REVERT_RUN.test(command)) {
      bump(session.reverts, 'agent ran a git revert or restore');
      session.reverted = true;
    }
    if (EDITS.has(name)) {
      session.commands.clear();
      if (path !== undefined)
        for (const key of session.reads.keys())
          if (key.startsWith(`${path}\0`)) session.reads.delete(key);
    }
    if (name === 'Read' && path !== undefined) {
      const key = `${path}\0${JSON.stringify([input.offset, input.limit])}`;
      session.reads.set(key, (session.reads.get(key) ?? 0) + 1);
    }
  }
}

function userLine(
  record: TranscriptRecord,
  session: SessionSignals,
  time: number,
): void {
  const results = blocks(record.message).filter(
    (block) => block.type === 'tool_result',
  );
  if (results.length > 0) {
    for (const result of results) toolResult(result, record, session, time);
    return;
  }
  const text = ownerText(record);
  if (text === undefined) return;
  if (text.startsWith('[Request interrupted by user')) {
    session.interrupted = true;
    return;
  }
  const revertAsked = REVERT_ASK.test(text);
  const corrects =
    session.interrupted ||
    session.reverted ||
    revertAsked ||
    RESTATEMENT.test(text);
  session.interrupted = false;
  session.reverted = false;
  if (revertAsked) bump(session.reverts, 'owner asked to revert');
  session.owner.push({ words: words(text), corrects });
}

function toolResult(
  result: TranscriptRecord,
  line: TranscriptRecord,
  session: SessionSignals,
  time: number,
): void {
  const id = result.tool_use_id;
  if (typeof id !== 'string') return;
  const call = session.pending.get(id);
  if (call === undefined) return;
  session.pending.delete(id);
  const head =
    call.command === undefined
      ? toolName(call.tool)
      : commandHead(call.command);
  if (
    time - call.time >= WAIT_MS &&
    !NOT_WAITS.has(call.tool) &&
    !askedOwner(line)
  )
    bump(session.waits, head);
  if (call.command === undefined) return;
  const key = call.command.trim().replaceAll(/\s+/g, ' ');
  const failedBefore = session.commands.get(key) === true;
  if (failedBefore) bump(session.retries, head);
  session.commands.set(key, result.is_error === true);
}

/** Whether the owner was asked to approve the call (`permissionDecision.source` `user_…`). */
function askedOwner(line: TranscriptRecord): boolean {
  const decision = line.permissionDecision;
  return (
    isObject(decision) &&
    typeof decision.source === 'string' &&
    decision.source.startsWith('user')
  );
}

/** A built-in tool's name; an MCP or other tool only as its kind. */
function toolName(tool: string): string {
  if (tool.startsWith('mcp__')) return 'mcp tool';
  return BUILT_IN_TOOL.test(tool) ? tool : 'other tool';
}

/** The text of a typed owner prompt; `undefined` for anything else. */
function ownerText(record: TranscriptRecord): string | undefined {
  if (
    record.isSidechain === true ||
    record.isMeta === true ||
    record.isCompactSummary === true ||
    record.isVisibleInTranscriptOnly === true
  )
    return undefined;
  const origin = isObject(record.origin) ? record.origin.kind : undefined;
  if (origin !== undefined && origin !== 'human') return undefined;
  const message = isObject(record.message) ? record.message : {};
  const text =
    typeof message.content === 'string'
      ? message.content
      : blocks(message)
          .filter((block) => block.type === 'text')
          .map((block) => (typeof block.text === 'string' ? block.text : ''))
          .join('\n');
  if (text.trim() === '') return undefined;
  if (origin === undefined && /^\s*</.test(text)) return undefined;
  return text;
}

/** The content words of a text in order: lower case, 4 to 20 letters, no stopword. */
function words(text: string): string[] {
  const found: string[] = [];
  for (const [word] of text.toLowerCase().matchAll(WORD))
    if (word.length >= 4 && word.length <= 20 && !STOPWORDS.has(word))
      found.push(word);
  return found;
}

/**
 * Corrections grouped by two neighbouring content words (a phrase such as
 * `absolute path`) that recur in corrections of several sessions; words in
 * many owner messages say nothing about one instruction and are left out,
 * and so is a phrase whose messages an earlier, larger one already holds.
 * Ties keep the order in which the phrases were first said.
 */
function correctionPatterns(sessions: readonly SessionSignals[]): Pattern[] {
  const messages = sessions.flatMap((session, index) =>
    session.owner.map((message) => ({ ...message, session: index })),
  );
  const frequency = new Map<string, number>();
  for (const message of messages)
    for (const word of new Set(message.words))
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const common =
    messages.length >= COMMON_FROM
      ? messages.length * COMMON_SHARE
      : Number.POSITIVE_INFINITY;
  const pairs = new Map<string, Set<number>>();
  for (const [index, message] of messages.entries()) {
    if (!message.corrects) continue;
    const useful = (word: string): boolean => {
      const count = frequency.get(word) ?? 0;
      return count >= 2 && count <= common && safe(word) === word;
    };
    for (const [at, first] of message.words.entries()) {
      const second = message.words[at + 1];
      if (second === undefined || first === second) continue;
      if (!useful(first) || !useful(second)) continue;
      const key = `${first} ${second}`;
      pairs.set(key, (pairs.get(key) ?? new Set()).add(index));
    }
  }
  const ranked = [...pairs]
    .map(([name, ids]) => {
      const mine = [...ids].map((id) => messages[id]);
      const own = new Set(mine.map((message) => message?.session));
      const days = new Set(
        [...own].flatMap((at) => [...(sessions[at ?? -1]?.days ?? [])]),
      );
      return { name, ids, sessions: own.size, days: days.size };
    })
    .filter((pair) => pair.sessions >= MIN_SESSIONS)
    .toSorted((a, b) => b.sessions - a.sessions || b.ids.size - a.ids.size);
  const covered = new Set<number>();
  const chosen: Pattern[] = [];
  for (const pair of ranked) {
    if ([...pair.ids].every((id) => covered.has(id))) continue;
    for (const id of pair.ids) covered.add(id);
    chosen.push({
      kind: 'correction',
      name: pair.name,
      occurrences: pair.ids.size,
      sessions: pair.sessions,
      days: pair.days,
    });
  }
  return chosen;
}

/** The files of a session read too often, by path (never printed: see `fileAlias`). */
function rereads(session: SessionSignals): Map<string, number> {
  const found = new Map<string, number>();
  for (const [key, count] of session.reads)
    if (count >= REREAD_LIMIT) {
      const path = key.slice(0, key.indexOf('\0'));
      found.set(path, Math.max(found.get(path) ?? 0, count));
    }
  return found;
}

/** A file only as its extension and rank, such as `md file 1`. */
function fileAlias(path: string, rank: number): string {
  const extension = EXTENSION.exec(path)?.[1]?.toLowerCase();
  return `${extension === undefined ? '' : `${extension} `}file ${rank + 1}`;
}

function tallyPatterns(
  sessions: readonly SessionSignals[],
  kind: Kind,
  tally: (session: SessionSignals) => ReadonlyMap<string, number>,
): Pattern[] {
  const totals = new Map<
    string,
    { occurrences: number; sessions: number; days: Set<string> }
  >();
  for (const session of sessions)
    for (const [name, count] of tally(session)) {
      const entry = totals.get(name) ?? {
        occurrences: 0,
        sessions: 0,
        days: new Set<string>(),
      };
      entry.occurrences += count;
      entry.sessions += 1;
      for (const day of session.days) entry.days.add(day);
      totals.set(name, entry);
    }
  return [...totals]
    .filter(([, entry]) => entry.sessions >= MIN_SESSIONS)
    .map(([name, entry]) => ({
      kind,
      name,
      occurrences: entry.occurrences,
      sessions: entry.sessions,
      days: entry.days.size,
    }))
    .toSorted(
      (a, b) =>
        b.sessions - a.sessions ||
        b.occurrences - a.occurrences ||
        a.name.localeCompare(b.name),
    );
}

/**
 * A known program with its subcommand (`bun test`, `git push`), past
 * `cd … &&` and leading variable assignments; any other program is
 * `other command`. Never an argument, a path or a script's name.
 */
export function commandHead(command: string): string {
  const tokens = (command.split('\n')[0] ?? '')
    .split(/&&|\|\||;|\|/)
    .map((segment) => segment.trim().split(/\s+/))
    .map((tokens) => tokens.filter((token) => !/^\w+=/.test(token)))
    .find((tokens) => tokens.length > 0 && tokens[0] !== 'cd');
  const [program = '', sub = ''] = tokens ?? [];
  const name = basename(program);
  if (!KNOWN_PROGRAMS.has(name)) return 'other command';
  return /^[a-z][a-z-]{1,20}$/.test(sub) ? `${name} ${sub}` : name;
}

/** A plain name, else `(name)`: no path, no free text, nothing that looks like a token. */
function safe(name: string): string {
  return SAFE_NAME.test(name) && !TOKEN_LIKE.test(name) ? name : '(name)';
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function blocks(message: unknown): TranscriptRecord[] {
  if (!isObject(message) || !Array.isArray(message.content)) return [];
  return message.content.filter(isObject);
}

function isObject(value: unknown): value is TranscriptRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type TranscriptRecord = Record<string, unknown>;

export interface Mined {
  readonly patterns: Pattern[];
  readonly sessions: number;
  readonly skipped: number;
}

export interface MineOptions {
  /** Lines before this time (ms) are left out. */
  readonly since: number;
  /** Keeps only working directories this accepts (a repo filter). */
  readonly keep?: (cwd: string) => boolean;
}

export interface SessionSignals {
  readonly days: Set<string>;
  readonly owner: OwnerMessage[];
  readonly reverts: Map<string, number>;
  readonly retries: Map<string, number>;
  readonly reads: Map<string, number>;
  readonly waits: Map<string, number>;
  /** Tool calls waiting for their result, by id. */
  readonly pending: Map<string, PendingCall>;
  /** Whether the last run of each command failed. */
  readonly commands: Map<string, boolean>;
  interrupted: boolean;
  /** Whether the agent reverted something since the owner's last message. */
  reverted: boolean;
}

interface OwnerMessage {
  readonly words: readonly string[];
  readonly corrects: boolean;
}

interface PendingCall {
  readonly tool: string;
  readonly command: string | undefined;
  readonly time: number;
}

export interface Pattern {
  readonly kind: Kind;
  /** Two content words, a command head, a file's base name or a fixed label. */
  readonly name: string;
  readonly occurrences: number;
  readonly sessions: number;
  readonly days: number;
}

type Kind = 'correction' | 'revert' | 'retry' | 'reread' | 'wait';
