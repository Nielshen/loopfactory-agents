import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INVALID_NAME } from '../usage/transcript.ts';
import { lineTokens, safeBranch, scanTokens } from './tokens.ts';

/** Synthetic transcript lines in the shape Claude Code writes (checked 2026-12-03). */
const SECRET = 'PROMPT-TEXT-MARKER';
const CWD = '/home/user/code/app';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-metrics-tokens-'));
  made.push(dir);
  return dir;
}

function reply(
  id: string,
  usage: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    type: 'assistant',
    uuid: `uuid-${id}`,
    sessionId: '3760c0cb-e071-4dc4-abf6-6399d2197b5f',
    cwd: CWD,
    gitBranch: 'feat/12-metrics-t1',
    timestamp: '2026-11-20T10:00:00.000Z',
    isSidechain: false,
    message: {
      id,
      role: 'assistant',
      content: [{ type: 'text', text: SECRET }],
      usage: {
        service_tier: 'standard',
        cache_creation: { ephemeral_5m_input_tokens: 0 },
        ...usage,
      },
    },
    ...extra,
  });
}

const USAGE = {
  input_tokens: 3,
  cache_creation_input_tokens: 100,
  cache_read_input_tokens: 900,
  output_tokens: 50,
};

describe('lineTokens', () => {
  test('reads the four usage counts and where the reply belongs', () => {
    expect(lineTokens(reply('msg_1', USAGE))).toEqual({
      key: 'reply:msg_1',
      time: Date.parse('2026-11-20T10:00:00.000Z'),
      day: '2026-11-20',
      cwd: CWD,
      session: '3760c0cb',
      branch: 'feat/12-metrics-t1',
      agent: 'main',
      uncached: 3,
      cacheWrite: 100,
      cacheRead: 900,
      output: 50,
    });
  });

  test('never carries transcript text', () => {
    const event = lineTokens(
      reply('msg_1', USAGE, { gitBranch: `${SECRET} branch` }),
    );
    expect(JSON.stringify(event)).not.toContain(SECRET);
  });

  test('takes the agent type from attributionAgent, then the file, then the sidechain flag', () => {
    expect(
      lineTokens(reply('m', USAGE, { attributionAgent: 'reviewer' }))?.agent,
    ).toBe('reviewer');
    expect(lineTokens(reply('m', USAGE), 'implementer')?.agent).toBe(
      'implementer',
    );
    expect(lineTokens(reply('m', USAGE, { isSidechain: true }))?.agent).toBe(
      'subagent',
    );
    expect(
      lineTokens(reply('m', USAGE, { attributionAgent: '../x y' }))?.agent,
    ).toBe(INVALID_NAME);
  });

  test('counts missing, negative or non-numeric fields as zero', () => {
    const event = lineTokens(
      reply('m', {
        input_tokens: -4,
        cache_read_input_tokens: '12',
        output_tokens: 7.9,
      }),
    );
    expect(event).toMatchObject({
      uncached: 0,
      cacheWrite: 0,
      cacheRead: 0,
      output: 7,
    });
  });

  test('falls back to the line uuid without a message id', () => {
    const line = JSON.parse(reply('m', USAGE)) as {
      message: Record<string, unknown>;
    };
    delete line.message.id;
    expect(lineTokens(JSON.stringify(line))?.key).toBe('reply:uuid-m');
  });

  test('skips lines that are not assistant replies with usage', () => {
    expect(lineTokens('not json "type":"assistant"')).toBeUndefined();
    expect(
      lineTokens(
        JSON.stringify({ type: 'user', message: { usage: USAGE }, cwd: CWD }),
      ),
    ).toBeUndefined();
    const noUsage = JSON.parse(reply('m', USAGE)) as {
      message: Record<string, unknown>;
    };
    delete noUsage.message.usage;
    expect(lineTokens(JSON.stringify(noUsage))).toBeUndefined();
    expect(
      lineTokens(reply('m', USAGE, { timestamp: 'yesterday' })),
    ).toBeUndefined();
  });

  test('leaves eval runs out', () => {
    expect(
      lineTokens(
        reply('m', USAGE, { cwd: '/tmp/loopfactory-eval-abc123/workspace' }),
      ),
    ).toBeUndefined();
  });

  test('labels a session id that is not hex as invalid', () => {
    expect(lineTokens(reply('m', USAGE, { sessionId: SECRET }))?.session).toBe(
      INVALID_NAME,
    );
  });
});

describe('safeBranch', () => {
  test('keeps plain branch names', () => {
    expect(safeBranch('feat/12-metrics-t1')).toBe('feat/12-metrics-t1');
    expect(safeBranch('renovate/oxlint-1.96.0')).toBe('renovate/oxlint-1.96.0');
  });

  test('names a missing branch or a detached HEAD unknown', () => {
    expect(safeBranch(undefined)).toBe('unknown');
    expect(safeBranch('')).toBe('unknown');
    expect(safeBranch('HEAD')).toBe('unknown');
  });

  test('refuses text, paths and token-like names', () => {
    for (const name of [
      `${SECRET} with spaces`,
      '/home/user/notes',
      'a/../b',
      'tok_Ab12Cd34Ef56Gh78Ij90',
      'fix/a0c2696d720b',
      'line\nbreak',
    ])
      expect(safeBranch(name)).toBe(INVALID_NAME);
  });
});

describe('scanTokens', () => {
  test('counts a reply once across its content-block lines and a resumed copy', async () => {
    const dir = await temp();
    const first = join(dir, 'one.jsonl');
    const resumed = join(dir, 'two.jsonl');
    await writeFile(
      first,
      [
        reply('msg_1', USAGE),
        reply('msg_1', USAGE),
        reply('msg_2', USAGE),
      ].join('\n'),
    );
    await writeFile(resumed, reply('msg_2', USAGE));
    const scan = await scanTokens([first, resumed]);
    expect(scan.skipped).toBe(0);
    expect(scan.events.map((event) => event.key)).toEqual([
      'reply:msg_1',
      'reply:msg_2',
    ]);
  });

  test('reads a subagent type from the meta file beside its transcript', async () => {
    const dir = await temp();
    const subagents = join(dir, 'session-1', 'subagents');
    await mkdir(subagents, { recursive: true });
    await writeFile(
      join(subagents, 'agent-a1.jsonl'),
      reply('msg_3', USAGE, { isSidechain: true }),
    );
    await writeFile(
      join(subagents, 'agent-a1.meta.json'),
      JSON.stringify({ agentType: 'test-implementer', description: SECRET }),
    );
    await writeFile(
      join(subagents, 'agent-a2.jsonl'),
      reply('msg_4', USAGE, { isSidechain: true }),
    );
    const scan = await scanTokens([
      join(subagents, 'agent-a1.jsonl'),
      join(subagents, 'agent-a2.jsonl'),
    ]);
    expect(scan.events.map((event) => event.agent)).toEqual([
      'test-implementer',
      'subagent',
    ]);
    expect(JSON.stringify(scan)).not.toContain(SECRET);
  });

  test('skips and counts a file it cannot read', async () => {
    const dir = await temp();
    const scan = await scanTokens([join(dir, 'missing.jsonl')]);
    expect(scan).toEqual({ events: [], skipped: 1 });
  });
});
