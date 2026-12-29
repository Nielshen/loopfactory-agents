/**
 * The short form of `check`'s result, the default in an agent's session
 * (`CLAUDECODE=1`, outside CI): what `check` prints stays in the context of
 * the session and is read again with every later turn. Green is one line;
 * red is only what failed, as the full report prints it. The notes and the
 * output of passed tools are counted, and `--full` prints them.
 */
import type { Io, ToolResult } from '../check.ts';
import type { RuleResult } from './shared.ts';

/** Whether this run prints the short form: asked for, or in an agent's session. */
export function isShort(
  asked: boolean | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const inCi = env.CI !== undefined && !/^(?:|0|false)$/.test(env.CI);
  return asked ?? (env.CLAUDECODE === '1' && !inCi);
}

export function shortReport(
  rules: readonly RuleResult[],
  tools: readonly ToolResult[],
  io: Io,
  report: Report,
): number {
  const badRules = rules.filter((rule) => rule.findings.length > 0);
  const badTools = tools.filter((tool) => tool.code !== 0);
  const code = report(
    badRules.map((rule) => ({ ...rule, notices: [] })),
    badTools.map(({ notes: _, ...tool }) => tool),
    io,
  );
  const passed = [
    count(rules.length - badRules.length, 'rule'),
    ...tools.filter((tool) => tool.code === 0).map(named),
  ].filter((part) => part !== '');
  const hidden = [
    count(
      [...rules.map((rule) => rule.notices), ...tools.map(notesOf)].flat()
        .length,
      'note',
    ),
    count(
      tools.filter(
        (tool) =>
          tool.code === 0 && tool.showOutput === true && tool.output !== '',
      ).length,
      'tool with warnings',
      'tools with warnings',
    ),
  ].filter((part) => part !== '');
  const more =
    hidden.length === 0 ? '' : ` (${hidden.join(', ')}: --full shows them)`;
  if (passed.length > 0 || more !== '')
    io.log(
      `${code === 0 ? 'check: green' : 'passed'}: ${passed.join(', ') || 'nothing'}${more}`,
    );
  return code;
}

/** `tests 1234 pass, 2 skip`: a run that skipped or ran nothing must not look like a full one. */
function named(tool: ToolResult): string {
  if (tool.name !== 'tests') return tool.name;
  const counts = ['pass', 'skip'].flatMap((word) => {
    const found = new RegExp(String.raw`^\s*(\d+) ${word}$`, 'm').exec(
      tool.output,
    )?.[1];
    return found === undefined ? [] : [`${found} ${word}`];
  });
  return [tool.name, counts.join(', ')].join(' ').trim();
}

function notesOf(tool: ToolResult): readonly string[] {
  return tool.notes ?? [];
}

function count(n: number, one: string, many = `${one}s`): string {
  return n === 0 ? '' : `${n} ${n === 1 ? one : many}`;
}

type Report = (
  rules: readonly RuleResult[],
  tools: readonly ToolResult[],
  io: Io,
) => number;
