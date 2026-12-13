/**
 * The adapter between promptfoo and the check scripts, and the only place
 * that knows promptfoo's assertion shape. For one run and one check it writes
 * `calls.json` and `answer.txt`, runs the check with the workspace path and
 * turns its exit code into pass or fail.
 *
 * promptfoo loads it as `file://…/run-check.ts:assert`; `run.ts` calls
 * `assert` directly and hands in the final answer from its Stop hook.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A promptfoo `javascript` assertion: `context.config` names the check. */
export async function assert(
  output: unknown,
  context: AssertionContext,
  finalAnswer?: string,
): Promise<GradingResult> {
  const check = context.config?.check;
  const name = context.config?.name ?? 'check';
  if (typeof check !== 'string')
    return { pass: false, score: 0, reason: 'no check configured' };
  const metadata = context.providerResponse?.metadata;
  const workspace = metadata?.workingDir;
  if (typeof workspace !== 'string')
    return { pass: false, score: 0, reason: 'no workspace in the response' };
  const answer = finalAnswer ?? (typeof output === 'string' ? output : '');
  const calls = normalizeCalls(metadata?.toolCalls ?? []);
  const result = await runCheck(check, workspace, calls, answer);
  return {
    pass: result.code === 0,
    score: result.code === 0 ? 1 : 0,
    reason: `${name}: exit ${result.code}${result.output === '' ? '' : `: ${result.output}`}`,
  };
}

/**
 * promptfoo's tool calls as `calls.json` holds them: tool and input, the
 * result as text, the call's id, and for a subagent's call the id of the
 * `Agent` call that started it (`parent`) and that call's `subagent_type`,
 * in the order the calls were made.
 */
export function normalizeCalls(raw: readonly RawToolCall[]): NormalizedCall[] {
  const agentOf = new Map<string, string>();
  for (const call of raw) {
    const type = isRecord(call.input) ? call.input.subagent_type : undefined;
    if (call.id !== undefined && typeof type === 'string')
      agentOf.set(call.id, type);
  }
  return raw.map((call) => {
    const output = text(call.output);
    const agent =
      call.parentToolUseId === undefined || call.parentToolUseId === null
        ? undefined
        : (agentOf.get(call.parentToolUseId) ?? 'unknown');
    return {
      tool: call.name,
      input: call.input ?? {},
      ...(typeof call.id === 'string' ? { id: call.id } : {}),
      ...(typeof call.parentToolUseId === 'string'
        ? { parent: call.parentToolUseId }
        : {}),
      ...(output === undefined ? {} : { output }),
      ...(agent === undefined ? {} : { agent }),
    };
  });
}

/** A tool result as text: a string, or the text blocks of a content list. */
function text(output: unknown): string | undefined {
  if (typeof output === 'string') return output;
  if (!Array.isArray(output)) return undefined;
  return output
    .map((block: unknown) =>
      isRecord(block) && typeof block.text === 'string' ? block.text : '',
    )
    .filter((part) => part !== '')
    .join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Runs one check script; never throws for a failing check. */
export async function runCheck(
  check: string,
  workspace: string,
  calls: readonly NormalizedCall[],
  answer: string,
): Promise<{ code: number; output: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-check-'));
  try {
    const callsFile = join(dir, 'calls.json');
    const answerFile = join(dir, 'answer.txt');
    await writeFile(callsFile, JSON.stringify(calls));
    await writeFile(answerFile, answer);
    const child = Bun.spawn(
      [
        process.execPath,
        check,
        '--workspace',
        workspace,
        '--calls',
        callsFile,
        '--answer',
        answerFile,
      ],
      { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, output: `${stdout}${stderr}`.trim().slice(0, 500) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface AssertionContext {
  readonly config?: { readonly check?: unknown; readonly name?: string };
  readonly providerResponse?: {
    readonly sessionId?: string;
    readonly metadata?: {
      readonly workingDir?: unknown;
      readonly toolCalls?: readonly RawToolCall[];
    };
  };
}

/** One entry of promptfoo's `metadata.toolCalls`. */
export interface RawToolCall {
  readonly id?: string;
  readonly name: string;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly parentToolUseId?: string | null;
}

interface NormalizedCall {
  readonly tool: string;
  readonly input: unknown;
  readonly id?: string;
  readonly parent?: string;
  readonly output?: string;
  readonly agent?: string;
}

interface GradingResult {
  readonly pass: boolean;
  readonly score: number;
  readonly reason: string;
}
