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
 *
 * Cost: one Bun start and two short commands (`sysctl`, `memory_pressure`
 * on macOS; two file reads on Linux), about 40 ms, per `Agent` call and
 * session start; no tokens on `ok`.
 */
import { join } from 'node:path';
import { takeSample } from '../../src/machine/sample.ts';
import {
  DEFAULT_THRESHOLDS,
  judgeMachine,
  parseMachineConfig,
} from '../../src/machine/verdict.ts';
import type { Sample, Thresholds, Verdict } from '../../src/machine/verdict.ts';

/** The guard's own budget; the hook entry's timeout is the outer bound. */
export const DEADLINE_MS = 250;
const AGENT_TOOLS = new Set(['Agent', 'Task']);

/**
 * The whole hook for one event: the answer, or `undefined` when the event
 * is not one it handles, the verdict is `ok`, or anything failed or took
 * longer than `deadlineMs`.
 */
export async function guard(
  input: unknown,
  probes: Probes,
  deadlineMs = DEADLINE_MS,
): Promise<Answer | undefined> {
  if (eventName(input) === undefined) return undefined;
  const root = projectRoot(input, probes.env);
  const work = (async () => {
    const limits = await probes.limits(root);
    const verdict = judgeMachine(await probes.sample(root), limits);
    return decide(input, verdict, limits);
  })();
  const late = new Promise<undefined>((resolve) => {
    setTimeout(() => {
      resolve(undefined);
    }, deadlineMs).unref();
  });
  try {
    return await Promise.race([work, late]);
  } catch {
    return undefined;
  }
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
 * `machine: { … }` of `harness.config.ts` read as text: plain `key: number`
 * and `key: true|false` pairs; the defaults when the file, the section or a
 * value cannot be read.
 */
export async function repoLimits(root: string): Promise<Thresholds> {
  const file = Bun.file(join(root, 'harness.config.ts'));
  if (!(await file.exists())) return DEFAULT_THRESHOLDS;
  const source = (await file.text()).replace(/\/\/[^\n]*/g, '');
  const section = /\bmachine\s*:\s*\{([^{}]*)\}/.exec(source);
  if (section === null) return DEFAULT_THRESHOLDS;
  const values: Record<string, number | boolean> = {};
  for (const pair of (section[1] ?? '').matchAll(
    /\b(\w+)\s*:\s*(true|false|\d+(?:\.\d+)?)\b/g,
  )) {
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

function message(verdict: Verdict): string {
  const why = verdict.reasons.join('; ');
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
