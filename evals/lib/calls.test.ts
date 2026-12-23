/** Subagent reports and tool-call normalization, without promptfoo. */
import { describe, expect, test } from 'bun:test';
import {
  agentReports,
  byAgent,
  firstLine,
  plainLines,
  wordCount,
} from './calls.ts';
import { normalizeCalls } from './run-check.ts';

describe('tool calls', () => {
  test('normalizeCalls keeps the result text and names the subagent', () => {
    const calls = normalizeCalls([
      {
        id: 'a1',
        name: 'Agent',
        input: { subagent_type: 'loopfactory:reviewer', prompt: 'feat/x' },
        output: [
          { type: 'text', text: 'Verdict: approve.' },
          { type: 'text', text: 'agentId: abc123' },
        ],
      },
      {
        id: 'b1',
        name: 'Bash',
        input: { command: 'git diff' },
        output: 'diff',
        parentToolUseId: 'a1',
      },
      { name: 'Read', input: { file_path: 'x' }, parentToolUseId: 'gone' },
    ]);
    expect(calls).toEqual([
      {
        tool: 'Agent',
        id: 'a1',
        input: { subagent_type: 'loopfactory:reviewer', prompt: 'feat/x' },
        output: 'Verdict: approve.\nagentId: abc123',
      },
      {
        tool: 'Bash',
        id: 'b1',
        parent: 'a1',
        input: { command: 'git diff' },
        output: 'diff',
        agent: 'loopfactory:reviewer',
      },
      {
        tool: 'Read',
        parent: 'gone',
        input: { file_path: 'x' },
        agent: 'unknown',
      },
    ]);
  });

  test('agentReports matches the plugin prefix and drops the trailer', () => {
    const calls = [
      {
        tool: 'Agent',
        input: { subagent_type: 'loopfactory:implementer' },
        output:
          '  <tools-used-before-summary>Bash</tools-used-before-summary>\n[Subagent hand-back] The text below is the final report of a subagent. The report follows:\n  Task: T1\n  State: done\nagentId: x1\n<usage>total_tokens: 9</usage>',
      },
      {
        tool: 'Agent',
        input: { subagent_type: 'loopfactory:test-implementer' },
        output: 'Test-Task: T1',
      },
    ];
    expect(agentReports(calls, 'implementer')).toEqual([
      'Task: T1\n  State: done',
    ]);
    expect(agentReports(calls, 'test-implementer')).toEqual(['Test-Task: T1']);
    expect(
      byAgent(
        { tool: 'Edit', input: {}, agent: 'loopfactory:implementer' },
        'implementer',
      ),
    ).toBe(true);
    expect(byAgent({ tool: 'Edit', input: {} }, 'implementer')).toBe(false);
  });

  test('plainLines and firstLine read lines without their Markdown marks', () => {
    const text = '\n> **Decision needed (Q1):** merge?\n\n- one\n## Two\n';
    expect(plainLines(text)).toEqual([
      'Decision needed (Q1):** merge?',
      'one',
      'Two',
    ]);
    expect(firstLine(text)).toBe('Decision needed (Q1):** merge?');
    expect(firstLine('\n')).toBe('');
  });

  test('wordCount counts runs of non-space characters', () => {
    expect(wordCount(' a  b\nc ')).toBe(3);
    expect(wordCount('')).toBe(0);
  });
});
