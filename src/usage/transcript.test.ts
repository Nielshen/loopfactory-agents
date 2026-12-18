import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  INVALID_NAME,
  lineEvents,
  safeName,
  scanTranscripts,
  transcriptFiles,
} from './transcript.ts';

/** Synthetic transcript lines in the shape Claude Code writes. */
const CWD = '/home/user/code/app';
const SECRET = 'PROMPT-TEXT-MARKER';
/** Names a model could write into a tool input that must never be stored. */
const UNSAFE_NAMES = [
  `${SECRET} with spaces`,
  '/home/user/private/notes',
  '../escape',
  'config.local',
  'tok_Ab12Cd34Ef56Gh78Ij90Kl12Mn34',
  'key-abcdefghij1234567890',
  'a0c2696d720b02fdc',
  'line\nbreak',
  'quote"d',
];

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-usage-transcripts-'));
  made.push(dir);
  return dir;
}

function base(
  uuid: string,
  timestamp = '2026-11-20T10:00:00.000Z',
): Record<string, unknown> {
  return {
    uuid,
    sessionId: 'session-1',
    cwd: CWD,
    timestamp,
    isSidechain: false,
  };
}

function assistant(
  uuid: string,
  blocks: readonly Record<string, unknown>[],
  timestamp?: string,
): string {
  return JSON.stringify({
    ...base(uuid, timestamp),
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: SECRET }, ...blocks],
    },
  });
}

function toolUse(
  id: string,
  name: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  return { type: 'tool_use', id, name, input };
}

function user(
  uuid: string,
  content: unknown,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    ...base(uuid),
    ...extra,
    type: 'user',
    message: { role: 'user', content },
  });
}

function uses(line: string): string[] {
  return lineEvents(line)
    .filter((event) => event.kind !== 'session')
    .map((event) => `${event.kind}:${event.item}`);
}

describe('lineEvents', () => {
  test('counts skills, agents, MCP tools and CLI verbs of an assistant line', () => {
    const line = assistant('u1', [
      toolUse('t1', 'Skill', { skill: 'handoff', args: SECRET }),
      toolUse('t2', 'Agent', {
        subagent_type: 'reviewer',
        prompt: SECRET,
        description: SECRET,
      }),
      toolUse('t3', 'Agent', { prompt: SECRET }),
      toolUse('t4', 'Task', { subagent_type: 'planner', prompt: SECRET }),
      toolUse('t5', 'mcp__docs__query', { query: SECRET }),
      toolUse('t6', 'Bash', {
        command: `cd /tmp && loopfactory check --fix && echo ${SECRET}`,
      }),
      toolUse('t7', 'Read', { file_path: SECRET }),
    ]);
    expect(uses(line)).toEqual([
      'skill:handoff',
      'agent:reviewer',
      'agent:general-purpose',
      'agent:planner',
      'mcp:mcp__docs__query',
      'cli:check',
    ]);
  });

  test('adds one session event with the day and working directory', () => {
    const events = lineEvents(
      assistant(
        'u1',
        [toolUse('t1', 'Skill', { skill: 'x' })],
        '2026-10-01T08:00:00Z',
      ),
    );
    expect(events.map((event) => [event.kind, event.day, event.cwd])).toEqual([
      ['skill', '2026-10-01', CWD],
      ['session', '2026-10-01', CWD],
    ]);
    expect(events[1]?.key).toBe(`session:session-1:2026-10-01:${CWD}`);
  });

  test('counts the session day of every user and assistant line, with or without a use', () => {
    const lines = [
      user('u1', `plain question ${SECRET}`),
      user('u2', [{ type: 'tool_result', tool_use_id: 't1', content: SECRET }]),
      assistant('u3', []),
    ];
    for (const line of lines)
      expect(lineEvents(line).map((event) => event.kind)).toEqual(['session']);
  });

  test('takes the UTC day of a timestamp with an offset', () => {
    const late = assistant('u1', [], '2026-11-20T23:30:00-02:00');
    const early = assistant('u2', [], '2026-11-21T00:30:00+02:00');
    expect(lineEvents(late)[0]?.day).toBe('2026-11-21');
    expect(lineEvents(early)[0]?.day).toBe('2026-11-20');
    expect(lineEvents(assistant('u3', [], 'not a time'))).toEqual([]);
  });

  test('counts a slash command typed by the user, as a string or a text block', () => {
    const tag =
      '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>';
    expect(uses(user('u1', `${tag}${SECRET}</command-args>`))).toEqual([
      'command:/review',
    ]);
    expect(
      uses(user('u2', [{ type: 'text', text: `${tag}</command-args>` }])),
    ).toEqual(['command:/review']);
  });

  test('counts no use on a meta line', () => {
    const tag = '<command-name>/review</command-name>';
    expect(uses(user('u1', tag, { isMeta: true }))).toEqual([]);
    expect(lineEvents(user('u1', tag, { isMeta: true }))).toHaveLength(1);
  });

  test('ignores a command tag that does not start the message', () => {
    const text = `${SECRET} <command-name>/review</command-name>`;
    expect(uses(user('u1', text))).toEqual([]);
    expect(
      uses(
        assistant('u2', [
          { type: 'text', text: '<command-name>/x</command-name>' },
        ]),
      ),
    ).toEqual([]);
  });

  test('ignores other line types, broken lines, missing context and eval runs', () => {
    const progress = JSON.stringify({
      ...base('u2'),
      type: 'progress',
      data: { type: 'user' },
      message: { content: [toolUse('t2', 'Skill', { skill: 'x' })] },
    });
    const noCwd = JSON.stringify({
      type: 'assistant',
      uuid: 'u3',
      message: { content: [toolUse('t3', 'Skill', { skill: 'x' })] },
    });
    const evalRun = JSON.stringify({
      ...base('u4'),
      cwd: '/tmp/loopfactory-eval-first-abc123/workspace',
      type: 'assistant',
      message: { content: [toolUse('t4', 'Skill', { skill: 'x' })] },
    });
    for (const line of [progress, noCwd, evalRun, '{"type":"user"', '', SECRET])
      expect(lineEvents(line)).toEqual([]);
  });

  test('replaces a name that is not a plain identifier', () => {
    const line = assistant('u1', [
      toolUse('t1', 'Skill', { skill: `${SECRET} with spaces` }),
      toolUse('t2', 'Agent', { subagent_type: 'a\nb' }),
    ]);
    expect(uses(line)).toEqual([
      `skill:${INVALID_NAME}`,
      `agent:${INVALID_NAME}`,
    ]);
  });

  test('never carries text, a path or a token from the line', () => {
    const blocks = UNSAFE_NAMES.flatMap((name, index) => [
      toolUse(`s${index}`, 'Skill', { skill: name, args: SECRET }),
      toolUse(`a${index}`, 'Agent', { subagent_type: name }),
      toolUse(`m${index}`, `mcp__${name}`, {}),
    ]);
    const line = assistant('u1', [
      ...blocks,
      toolUse('b1', 'Bash', { command: `loopfactory ${SECRET}` }),
    ]);
    const stored = JSON.stringify(
      lineEvents(line).map(({ kind, item, day }) => ({ kind, item, day })),
    );
    expect(stored).not.toContain(SECRET);
    for (const name of UNSAFE_NAMES)
      expect(stored).not.toContain(JSON.stringify(name).slice(1, -1));
    const commands = UNSAFE_NAMES.map((name, index) =>
      user(`c${index}`, `<command-name>${name}</command-name>`),
    );
    for (const command of commands)
      expect(uses(command).every((use) => use.endsWith(INVALID_NAME))).toBe(
        true,
      );
  });
});

describe('safeName', () => {
  test('keeps identifiers and replaces anything else', () => {
    for (const name of [
      'handoff',
      'plugin:skill',
      '/review',
      'mcp__a-b__c_d',
      'general-purpose',
      'mcp__claude_ai_Gmail__search_threads',
    ])
      expect(safeName(name)).toBe(name);
    for (const name of [...UNSAFE_NAMES, '', 'x'.repeat(101), 'a/b', '-x'])
      expect(safeName(name)).toBe(INVALID_NAME);
  });
});

describe('transcriptFiles and scanTranscripts', () => {
  test('reads session and subagent transcripts and counts each call once', async () => {
    const dir = await temp();
    const sub = join(dir, 'project', 'session-1', 'subagents');
    await mkdir(sub, { recursive: true });
    const call = assistant('u1', [
      toolUse('t1', 'Skill', { skill: 'handoff' }),
    ]);
    await writeFile(join(dir, 'project', 'session-1.jsonl'), `${call}\n`);
    await writeFile(
      join(dir, 'project', 'session-2.jsonl'),
      `${call}\n${assistant('u2', [toolUse('t2', 'Skill', { skill: 'handoff' })])}\n`,
    );
    await writeFile(
      join(sub, 'agent-a.jsonl'),
      `${assistant('u3', [toolUse('t3', 'mcp__docs__query', {})])}\n`,
    );
    await writeFile(join(dir, 'project', 'notes.txt'), SECRET);
    const listed = await transcriptFiles(dir, 0);
    expect(listed.skipped).toBe(0);
    expect(listed.files).toHaveLength(3);
    const { events, skipped } = await scanTranscripts(listed.files);
    expect(skipped).toBe(0);
    expect(
      events
        .filter((event) => event.kind !== 'session')
        .map((event) => event.item)
        .toSorted(),
    ).toEqual(['handoff', 'handoff', 'mcp__docs__query']);
    expect(events.filter((event) => event.kind === 'session')).toHaveLength(1);
  });

  test('skips a file it cannot read, counting nothing from it', async () => {
    const dir = await temp();
    const good = join(dir, 'good.jsonl');
    const locked = join(dir, 'locked.jsonl');
    await writeFile(
      good,
      `${assistant('u1', [toolUse('t1', 'Skill', { skill: 'a' })])}\n`,
    );
    await writeFile(
      locked,
      `${assistant('u2', [toolUse('t2', 'Skill', { skill: 'b' })])}\n`,
    );
    await chmod(locked, 0o000);
    const missing = join(dir, 'missing.jsonl');
    const { events, skipped } = await scanTranscripts([good, locked, missing]);
    await chmod(locked, 0o600);
    expect(skipped).toBe(2);
    expect(
      events.filter((event) => event.kind === 'skill').map((e) => e.item),
    ).toEqual(['a']);
  });

  test('skips files not modified since the cutoff and a missing directory', async () => {
    const dir = await temp();
    const old = join(dir, 'old.jsonl');
    await writeFile(old, '');
    await writeFile(join(dir, 'new.jsonl'), '');
    const past = new Date('2020-01-01T00:00:00Z');
    await utimes(old, past, past);
    const listed = await transcriptFiles(
      dir,
      Date.parse('2021-01-01T00:00:00Z'),
    );
    expect(listed.files).toEqual([join(dir, 'new.jsonl')]);
    expect(await transcriptFiles(join(dir, 'missing'), 0)).toEqual({
      files: [],
      skipped: 0,
    });
  });
});
