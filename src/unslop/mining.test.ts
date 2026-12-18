import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, commandHead, mineTranscripts, patterns } from './mining.ts';
import type { SessionSignals } from './mining.ts';

/** Synthetic transcript lines: never real transcript text. */
const CANARY = 'zebra-canary-7781';
let clock = Date.parse('2026-12-01T10:00:00Z');

function at(minutes = 1): string {
  clock += minutes * 60_000;
  return new Date(clock).toISOString();
}

function owner(session: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    sessionId: session,
    cwd: '/work/app',
    timestamp: at(),
    uuid: `u-${clock}`,
    origin: { kind: 'human' },
    message: { role: 'user', content: text },
  });
}

function call(
  session: string,
  id: string,
  name: string,
  input: Record<string, unknown>,
): string {
  return JSON.stringify({
    type: 'assistant',
    sessionId: session,
    cwd: '/work/app',
    timestamp: at(),
    uuid: `a-${id}`,
    message: { content: [{ type: 'tool_use', id, name, input }] },
  });
}

function result(
  session: string,
  id: string,
  isError: boolean,
  minutes = 1,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    ...extra,
    type: 'user',
    sessionId: session,
    cwd: '/work/app',
    timestamp: at(minutes),
    uuid: `r-${id}`,
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          is_error: isError,
          content: CANARY,
        },
      ],
    },
  });
}

function session(id: string): string[] {
  return [
    owner(id, `Build the export page ${CANARY}.`),
    owner(id, 'As I said: use absolute paths in every worktree command.'),
    call(id, `${id}-1`, 'Bash', { command: 'cd /work/app && bun test' }),
    result(id, `${id}-1`, true),
    call(id, `${id}-2`, 'Bash', { command: 'cd /work/app && bun test' }),
    result(id, `${id}-2`, true),
    ...Array.from({ length: 5 }, (_, index) => [
      call(id, `${id}-r${index}`, 'Read', { file_path: '/work/app/plan.md' }),
      result(id, `${id}-r${index}`, false),
    ]).flat(),
    call(id, `${id}-3`, 'Bash', { command: 'bun run build' }),
    result(id, `${id}-3`, false, 9),
    call(id, `${id}-4`, 'Bash', { command: 'git checkout -- src/page.ts' }),
    result(id, `${id}-4`, false),
    owner(id, '[Request interrupted by user]'),
    owner(id, 'Write the plan file.'),
  ];
}

function mine(lines: readonly string[]): ReturnType<typeof patterns> {
  const sessions = new Map<string, SessionSignals>();
  collect(lines, sessions, { since: 0 });
  return patterns([...sessions.values()]);
}

describe('mining', () => {
  test('finds corrections, reverts, retries, rereads and waits across sessions', () => {
    const found = mine([...session('s1'), ...session('s2')]);
    const names = found.map((pattern) => `${pattern.kind}:${pattern.name}`);
    expect(names).toContain('correction:absolute paths');
    expect(names).toContain('revert:agent ran a git revert or restore');
    expect(names).toContain('retry:bun test');
    expect(names).toContain('reread:md file 1');
    expect(names).toContain('wait:bun run');
    expect(found.every((pattern) => pattern.sessions === 2)).toBe(true);
    expect(JSON.stringify(found)).not.toContain(CANARY);
    expect(JSON.stringify(found)).not.toContain('/work/app');
  });

  test('the message after an interrupt counts as a correction', () => {
    const found = mine([...session('s1'), ...session('s2')]);
    expect(
      found.some(
        (pattern) =>
          pattern.kind === 'correction' && pattern.name === 'write plan',
      ),
    ).toBe(true);
  });

  test('one session is not a pattern', () => {
    expect(mine(session('s1'))).toEqual([]);
  });

  test('subagent prompts, eval runs and system messages are not the owner', () => {
    const variant = (id: string, change: Record<string, unknown>): string =>
      JSON.stringify({
        ...(JSON.parse(owner(id, 'Never use relative paths again.')) as Record<
          string,
          unknown
        >),
        ...change,
      });
    const lines = ['s1', 's2'].flatMap((id) => [
      variant(id, { isSidechain: true }),
      variant(id, { cwd: '/tmp/loopfactory-eval-x-1/workspace' }),
      variant(id, { origin: { kind: 'task-notification' } }),
    ]);
    expect(mine(lines)).toEqual([]);
  });

  test('reads files and skips the ones it cannot read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-unslop-mining-'));
    await writeFile(join(dir, 'a.jsonl'), session('s1').join('\n'));
    await writeFile(join(dir, 'b.jsonl'), session('s2').join('\n'));
    const mined = await mineTranscripts(
      [join(dir, 'a.jsonl'), join(dir, 'b.jsonl'), join(dir, 'gone.jsonl')],
      { since: 0, keep: (cwd) => cwd === '/work/app' },
    );
    expect(mined.sessions).toBe(2);
    expect(mined.skipped).toBe(1);
    expect(mined.patterns.length).toBeGreaterThan(0);
  });
});

describe('mining: no false patterns', () => {
  test('ordinary prompts with negations are no correction', () => {
    const prompts = [
      'Bitte die Token-Refresh-Logik nicht im Client, immer im Server bauen.',
      'Never log the token refresh; use the server instead.',
      'No rush: build the token refresh page, not the settings.',
    ];
    const lines = ['s1', 's2', 's3'].flatMap((id) =>
      prompts.map((text) => owner(id, text)),
    );
    expect(mine(lines).filter((p) => p.kind === 'correction')).toEqual([]);
  });

  test('red, edit, green is no retry, and paging through a file is no reread', () => {
    const lines = ['s1', 's2', 's3'].flatMap((id) => [
      call(id, `${id}-1`, 'Bash', { command: 'bun test' }),
      result(id, `${id}-1`, true),
      call(id, `${id}-e`, 'Edit', { file_path: '/work/app/a.ts' }),
      result(id, `${id}-e`, false),
      call(id, `${id}-2`, 'Bash', { command: 'bun test' }),
      result(id, `${id}-2`, true),
      call(id, `${id}-e2`, 'Write', { file_path: '/work/app/a.ts' }),
      result(id, `${id}-e2`, false),
      call(id, `${id}-3`, 'Bash', { command: 'bun test' }),
      result(id, `${id}-3`, false),
      ...Array.from({ length: 6 }, (_, page) => [
        call(id, `${id}-p${page}`, 'Read', {
          file_path: '/work/app/big.ts',
          offset: page * 100,
          limit: 100,
        }),
        result(id, `${id}-p${page}`, false),
      ]).flat(),
    ]);
    expect(mine(lines)).toEqual([]);
  });

  test('subagents, owner approvals and compaction summaries are left out', () => {
    const lines = ['s1', 's2'].flatMap((id) => [
      call(id, `${id}-a`, 'Agent', { subagent_type: 'reviewer' }),
      result(id, `${id}-a`, false, 12),
      call(id, `${id}-b`, 'Bash', { command: 'bun run build' }),
      result(id, `${id}-b`, false, 12, {
        permissionDecision: { decision: 'accept', source: 'user_temporary' },
      }),
      JSON.stringify({
        ...(JSON.parse(
          owner(id, 'As I said, the session being summarized.'),
        ) as Record<string, unknown>),
        isCompactSummary: true,
      }),
    ]);
    expect(mine(lines)).toEqual([]);
  });

  test('an MCP tool is named only as its kind', () => {
    const lines = ['s1', 's2'].flatMap((id) => [
      call(id, `${id}-m`, 'mcp__private-data__read_diary', {}),
      result(id, `${id}-m`, false, 9),
    ]);
    expect(mine(lines).map((p) => p.name)).toEqual(['mcp tool']);
  });
});

describe('commandHead', () => {
  test('keeps the program and its subcommand, never arguments or paths', () => {
    expect(commandHead('cd /x && FOO=1 bun test src/a.test.ts')).toBe(
      'bun test',
    );
    expect(commandHead('/usr/bin/git push origin main')).toBe('git push');
    expect(commandHead('./scripts/patient-x.sh --fast')).toBe('other command');
    expect(commandHead('deploy a1b2c3d4e5f6a7b8c9d0')).toBe('other command');
    expect(commandHead('git a1b2c3d4e5f6')).toBe('git');
  });
});
