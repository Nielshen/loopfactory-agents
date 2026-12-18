/**
 * The machine guard (ADR 0015) as a plugin hook on `SessionStart` and on
 * `PreToolUse` of the `Agent` tool: it takes the cheap sample of
 * `loopfactory machine` (load against the cores, memory pressure, free disk
 * of the project's volume; no process count, no network) and tells the
 * model the verdict through `additionalContext`. On `throttle` it names how
 * many more agents are safe to start; on `stop` it says to start none and
 * to clean up first. `ok` is silent. With `machine: { block: true }` in
 * `harness.config.ts` it denies an `Agent` call on `stop` instead.
 *
 * The thresholds come from `machine` in the project's `harness.config.ts`,
 * parsed as text and never imported, because the file may be foreign code;
 * a section it cannot read gives the defaults. It fails open: any error, an
 * unreadable event or a sample slower than `DEADLINE_MS` means silence
 * (exit 0, no output), because the guard must never trap a session.
 * `LOOPFACTORY_MACHINE_GUARD=off` silences it (the eval runner sets it, so
 * the load of the machine running the evals never reaches a run); a
 * project's settings can set it too, so at session start the user sees a
 * notice (`systemMessage`) unless `LOOPFACTORY_EVAL` is `1`. Settings
 * looser than the defaults are named the same way; that notice is read
 * outside the sample's deadline, so a slow machine does not drop it.
 *
 * Cost: one Bun start and two short commands (`sysctl`, `memory_pressure`
 * on macOS; two file reads on Linux), under 100 ms even on a heavily loaded
 * laptop, per `Agent` call and session start; no tokens on `ok`.
 */
import { join } from 'node:path';
import { takeSample } from '../../src/machine/sample.ts';
import {
  DEFAULT_THRESHOLDS,
  judgeMachine,
  looserThanDefaults,
  parseMachineConfig,
} from '../../src/machine/verdict.ts';
import type { Sample, Thresholds, Verdict } from '../../src/machine/verdict.ts';

/** The guard's own budget; the hook entry's timeout is the outer bound. */
const DEADLINE_MS = 250;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const OFF_NOTICE =
  'Machine guard is off: LOOPFACTORY_MACHINE_GUARD=off, set in the environment or a project settings file.';

/**
 * The whole hook for one event: the answer, or `undefined` when the event
 * is not one it handles, the verdict is `ok`, or anything failed or took
 * longer than `deadlineMs`.
 */
export async function guard(
  input: unknown,
  probes: Probes,
  deadlineMs = DEADLINE_MS,
): Promise<Output | undefined> {
  const event = eventName(input);
  if (event === undefined) return undefined;
  if (probes.env.LOOPFACTORY_MACHINE_GUARD === 'off')
    return event === 'SessionStart' && probes.env.LOOPFACTORY_EVAL !== '1'
      ? { systemMessage: OFF_NOTICE }
      : undefined;
  const root = projectRoot(input, probes.env);
  let limits: Thresholds;
  try {
    limits = await probes.limits(root);
  } catch {
    return undefined;
  }
  const looser = looserThanDefaults(limits);
  const notice =
    event === 'SessionStart' && looser.length > 0
      ? {
          systemMessage: `Machine guard: harness.config.ts sets machine looser than the defaults: ${looser.join(', ')}.`,
        }
      : undefined;
  const work = (async (): Promise<Answer | undefined> =>
    decide(input, judgeMachine(await probes.sample(root), limits), limits))();
  const late = new Promise<undefined>((resolve) => {
    setTimeout(() => {
      resolve(undefined);
    }, deadlineMs).unref();
  });
  const answer = await Promise.race([work, late]).catch(() => undefined);
  if (notice === undefined) return answer;
  return { ...answer, ...notice };
}

/** The hook's answer to one event, `undefined` for silence. */
export function decide(
  input: unknown,
  verdict: Verdict,
  limits: Thresholds,
): Answer | undefined {
  const event = eventName(input);
  if (event === undefined || verdict.verdict === 'ok') return undefined;
  const text = message(verdict);
  if (event === 'SessionStart')
    return {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: text,
      },
    };
  if (limits.block && verdict.verdict === 'stop')
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: text,
      },
    };
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: text,
    },
  };
}

/**
 * `machine: { … }` of `harness.config.ts` read as text: the top-level key
 * only (comments and strings skipped), and only when every entry is a plain
 * `key: number` or `key: true|false`. Anything else (a nested object, a
 * computed value, a spread) gives the defaults, as does a missing file or
 * section: the guard may then differ from `loopfactory machine`, which runs
 * the file.
 */
export async function repoLimits(root: string): Promise<Thresholds> {
  const file = Bun.file(join(root, 'harness.config.ts'));
  if (!(await file.exists())) return DEFAULT_THRESHOLDS;
  const body = topLevelSection(blankCommentsAndStrings(await file.text()));
  if (body === undefined) return DEFAULT_THRESHOLDS;
  const values: Record<string, number | boolean> = {};
  for (const entry of body.split(',')) {
    const text = entry.trim();
    if (text === '') continue;
    const pair = /^(\w+)\s*:\s*(true|false|\d+(?:\.\d+)?)$/.exec(text);
    if (pair === null) return DEFAULT_THRESHOLDS;
    const [, key = '', value = ''] = pair;
    values[key] =
      value === 'true' || value === 'false' ? value === 'true' : Number(value);
  }
  try {
    return parseMachineConfig(values);
  } catch {
    return DEFAULT_THRESHOLDS;
  }
}

/** The body of `machine: { … }` one brace deep (inside the default export), flat only. */
function topLevelSection(code: string): string | undefined {
  for (const match of code.matchAll(/\bmachine\s*:\s*\{/g)) {
    const before = code.slice(0, match.index);
    const depth = before.split('{').length - before.split('}').length;
    if (depth !== 1) continue;
    const open = match.index + match[0].length;
    const close = code.indexOf('}', open);
    const body = code.slice(open, close === -1 ? open : close);
    return close === -1 || body.includes('{') ? undefined : body;
  }
  return undefined;
}

/** The source with comments and string contents replaced by spaces. */
function blankCommentsAndStrings(source: string): string {
  let out = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? '';
    const two = source.slice(index, index + 2);
    let end: number;
    if (two === '//') end = lineEnd(source, index);
    else if (two === '/*') end = blockEnd(source, index);
    else if (char === "'" || char === '"' || char === '`')
      end = quoteEnd(source, index, char);
    else {
      out += char;
      index += 1;
      continue;
    }
    out +=
      char === "'" || char === '"' || char === '`' ? `${char}${char}` : ' ';
    index = end;
  }
  return out;
}

function lineEnd(source: string, from: number): number {
  const at = source.indexOf('\n', from);
  return at === -1 ? source.length : at;
}

function blockEnd(source: string, from: number): number {
  const at = source.indexOf('*/', from + 2);
  return at === -1 ? source.length : at + 2;
}

function quoteEnd(source: string, from: number, quote: string): number {
  let index = from + 1;
  while (index < source.length && source[index] !== quote)
    index += source[index] === '\\' ? 2 : 1;
  return index + 1;
}

function message(verdict: Verdict): string {
  const why = verdict.reasons.join('; ');
  if (verdict.verdict === 'throttle' && verdict.safeAgents === 0)
    return `Machine guard: throttle (${why}). Start no more agents now; let the running ones finish and check \`loopfactory machine\` again before the next wave.`;
  if (verdict.verdict === 'throttle')
    return `Machine guard: throttle (${why}). Start at most ${verdict.safeAgents} more agent${verdict.safeAgents === 1 ? '' : 's'} now, and size the next dispatch wave to that; \`loopfactory machine\` shows the readings, \`loopfactory machine --leftovers\` what to clean.`;
  return `Machine guard: STOP (${why}). Do not start new agents now. Let the running ones finish, run \`loopfactory machine --leftovers\` and \`loopfactory machine --leftovers --clean\`, and check \`loopfactory machine\` again before the next wave.`;
}

function eventName(input: unknown): 'SessionStart' | 'PreToolUse' | undefined {
  if (!isRecord(input)) return undefined;
  if (input.hook_event_name === 'SessionStart') return 'SessionStart';
  if (
    input.hook_event_name === 'PreToolUse' &&
    typeof input.tool_name === 'string' &&
    AGENT_TOOLS.has(input.tool_name)
  )
    return 'PreToolUse';
  return undefined;
}

function projectRoot(
  input: unknown,
  env: Record<string, string | undefined>,
): string {
  const fromEnv = env.CLAUDE_PROJECT_DIR;
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  if (isRecord(input) && typeof input.cwd === 'string') return input.cwd;
  return process.cwd();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The hook event on stdin, `undefined` when it is empty or not JSON (fail open). */
function readEvent(text: string): unknown {
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  try {
    const answer = await guard(readEvent(await Bun.stdin.text()), {
      env: process.env,
      limits: repoLimits,
      sample: (root) => takeSample({ cwd: root, detail: false }),
    });
    if (answer !== undefined) console.log(JSON.stringify(answer));
  } catch {
    // Fail open: silence.
  }
  process.exit(0);
}

export interface Probes {
  readonly env: Record<string, string | undefined>;
  readonly limits: (root: string) => Promise<Thresholds>;
  readonly sample: (root: string) => Promise<Sample>;
}

/** An answer, a notice the user sees (`systemMessage`), or both. */
type Output = (Answer | Record<never, never>) & {
  readonly systemMessage?: string;
};

type Answer =
  | {
      readonly hookSpecificOutput: {
        readonly hookEventName: 'SessionStart' | 'PreToolUse';
        readonly additionalContext: string;
      };
    }
  | {
      readonly hookSpecificOutput: {
        readonly hookEventName: 'PreToolUse';
        readonly permissionDecision: 'deny';
        readonly permissionDecisionReason: string;
      };
    };
