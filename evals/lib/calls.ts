/**
 * What a check script gets (docs/plan/evals.md, section 9.3): the run's workspace, the
 * normalized tool calls and the final answer. The contract is
 *
 *   bun checks/<name>.ts --workspace <dir> --calls <calls.json> --answer <answer.txt>
 *
 * and the exit code: 0 the check passed, anything else it failed. Nothing in
 * a check calls a model. This file has no runner dependency.
 */
import { readFile } from 'node:fs/promises';

/** Parses the check arguments and reads the calls and the answer. */
export async function readCheckInput(
  argv: readonly string[],
): Promise<CheckInput> {
  const workspace = argument(argv, '--workspace');
  const callsFile = argument(argv, '--calls');
  const answerFile = argument(argv, '--answer');
  const raw: unknown = JSON.parse(await readFile(callsFile, 'utf8'));
  if (!Array.isArray(raw)) throw new Error(`${callsFile} is not a list`);
  return {
    workspace,
    calls: raw.filter(isToolCall),
    answer: await readFile(answerFile, 'utf8'),
  };
}

/** The `command` of a `Bash` call, or `undefined` for any other call. */
export function bashCommand(call: ToolCall): string | undefined {
  if (call.tool !== 'Bash') return undefined;
  const command = call.input.command;
  return typeof command === 'string' ? command : undefined;
}

/**
 * The reports of the subagents whose type matches `agent` (`reviewer` also
 * matches the plugin's `loopfactory:reviewer`): the results of their
 * `Agent` calls without what Claude Code wraps around them (the hand-back
 * frame before the report, the agent id and usage lines after it).
 */
export function agentReports(
  calls: readonly ToolCall[],
  agent: string,
): string[] {
  return calls
    .filter((call) => AGENT_TOOLS.has(call.tool) && isAgent(call, agent))
    .map((call) => withoutTrailer(call.output ?? ''));
}

/** True when `call` was made by a subagent whose type matches `agent`. */
export function byAgent(call: ToolCall, agent: string): boolean {
  return call.agent !== undefined && matchesAgent(call.agent, agent);
}

/** Words as a reader counts them: runs of non-space characters. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

/** The first non-empty line of an answer, as `plainLines` reads it; empty without one. */
export function firstLine(text: string): string {
  return plainLines(text)[0] ?? '';
}

/** The non-empty lines of a Markdown text, without quote, heading, list or emphasis marks at their start. */
export function plainLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/^[\s>#*_`-]+/, '').trim())
    .filter((line) => line !== '');
}

const AGENT_TOOLS = new Set(['Agent', 'Task']);
/** The last words of Claude Code's hand-back frame before a subagent's report. */
const FRAME_END = 'The report follows:';

function isAgent(call: ToolCall, agent: string): boolean {
  const type = call.input.subagent_type;
  return typeof type === 'string' && matchesAgent(type, agent);
}

function matchesAgent(type: string, agent: string): boolean {
  return type === agent || type.endsWith(`:${agent}`);
}

function withoutTrailer(report: string): string {
  const frameEnd = report.indexOf(FRAME_END);
  const body =
    frameEnd === -1 ? report : report.slice(frameEnd + FRAME_END.length);
  return body
    .replace(/<usage>[\s\S]*?<\/usage>/g, '')
    .replace(
      /<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>/g,
      '',
    )
    .split('\n')
    .filter((line) => !/^\s*agentId:/.test(line))
    .join('\n')
    .trim();
}

function argument(argv: readonly string[], name: string): string {
  const index = argv.indexOf(name);
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined) throw new Error(`missing ${name} <value>`);
  return value;
}

function isToolCall(value: unknown): value is ToolCall {
  return (
    typeof value === 'object' &&
    value !== null &&
    'tool' in value &&
    typeof value.tool === 'string' &&
    'input' in value &&
    typeof value.input === 'object' &&
    value.input !== null &&
    (!('output' in value) || typeof value.output === 'string') &&
    (!('agent' in value) || typeof value.agent === 'string') &&
    (!('id' in value) || typeof value.id === 'string') &&
    (!('parent' in value) || typeof value.parent === 'string')
  );
}

export interface CheckInput {
  readonly workspace: string;
  readonly calls: readonly ToolCall[];
  readonly answer: string;
}

/** One tool call of the run, the main agent's and its subagents' alike. */
export interface ToolCall {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** The tool's result as text, when the runner reported one. */
  readonly output?: string;
  /** The subagent type that made the call; absent for the main agent. */
  readonly agent?: string;
  /** The call's id, when the runner reported one. */
  readonly id?: string;
  /** For a subagent's call: the id of the `Agent` call that started it. */
  readonly parent?: string;
}
