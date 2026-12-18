import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { metrics, parseMetricsArgs } from './metrics.ts';

/** Recorded `gh api graphql` output, scrubbed; its bodies and titles hold markers. */
const RECORDED = join(
  import.meta.dir,
  'metrics',
  'fixtures',
  'gh-merged-prs.jsonl',
);
const SECRET = 'PROMPT-TEXT-MARKER';
const NOW = new Date('2026-11-28T12:00:00Z');
/** A working directory that does not exist, in an `app.worktrees` folder: repo `app`. */
const APP_CWD = '/nonexistent-metrics-test/app.worktrees/t1';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-metrics-'));
  made.push(dir);
  return dir;
}

async function ghOnPath(code: number): Promise<Record<string, string>> {
  const bin = await temp();
  await writeFile(
    join(bin, 'gh'),
    code === 0
      ? `#!/bin/sh\ncat '${RECORDED}'\n`
      : `#!/bin/sh\necho 'HTTP 401: Bad credentials' >&2\nexit ${code}\n`,
  );
  await chmod(join(bin, 'gh'), 0o755);
  return { PATH: `${bin}:${process.env.PATH ?? ''}` };
}

function reply(
  id: string,
  tokens: readonly [number, number, number, number],
  extra: Record<string, unknown> = {},
): string {
  const [uncached, write, read, output] = tokens;
  return JSON.stringify({
    type: 'assistant',
    uuid: `uuid-${id}`,
    sessionId: 'aaaaaaaa-0000-4000-8000-000000000000',
    cwd: APP_CWD,
    gitBranch: 'feat/1-thing-t1',
    timestamp: '2026-11-20T10:00:00.000Z',
    message: {
      id,
      content: [{ type: 'text', text: SECRET }],
      usage: {
        input_tokens: uncached,
        cache_creation_input_tokens: write,
        cache_read_input_tokens: read,
        output_tokens: output,
      },
    },
    ...extra,
  });
}

async function projects(): Promise<string> {
  const dir = await temp();
  const session = join(dir, '-app');
  const subagents = join(
    session,
    'aaaaaaaa-0000-4000-8000-000000000000',
    'subagents',
  );
  await mkdir(subagents, { recursive: true });
  await writeFile(
    join(session, 'aaaaaaaa-0000-4000-8000-000000000000.jsonl'),
    [
      reply('m1', [10, 90, 900, 40]),
      reply('m1', [10, 90, 900, 40]),
      reply('m2', [0, 0, 0, 5], { timestamp: '2026-10-01T10:00:00.000Z' }),
      reply('m3', [0, 100, 0, 5], {
        sessionId: 'bbbbbbbb-0000-4000-8000-000000000000',
        gitBranch: 'HEAD',
        timestamp: '2026-11-21T10:00:00.000Z',
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'uuid-review-call',
        sessionId: 'aaaaaaaa-0000-4000-8000-000000000000',
        cwd: APP_CWD,
        gitBranch: 'fix/2-crash',
        timestamp: '2026-11-04T10:00:00.000Z',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_review',
              name: 'Agent',
              input: { subagent_type: 'loopfactory:reviewer', prompt: SECRET },
            },
          ],
        },
      }),
    ].join('\n'),
  );
  await writeFile(
    join(subagents, 'agent-a1.jsonl'),
    reply('m4', [0, 0, 1000, 60], {
      isSidechain: true,
      attributionAgent: 'reviewer',
    }),
  );
  return dir;
}

async function runMetrics(
  args: readonly string[],
  env: Record<string, string>,
): Promise<{ code: number; lines: string[]; errors: string[] }> {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await metrics(
    args,
    { log: (line) => lines.push(line), error: (line) => errors.push(line) },
    { ...process.env, ...env },
    NOW,
  );
  return { code, lines, errors };
}

describe('parseMetricsArgs', () => {
  test('defaults to the last 28 days, today included', () => {
    expect(parseMetricsArgs([], NOW)).toEqual({
      range: { since: '2026-11-01', until: '2026-11-28' },
    });
    expect(parseMetricsArgs(['--days', '7'], NOW)?.range).toEqual({
      since: '2026-11-22',
      until: '2026-11-28',
    });
  });

  test('takes an explicit range, a gh repo and a projects dir', () => {
    expect(
      parseMetricsArgs(
        [
          '--since',
          '2026-11-01',
          '--until',
          '2026-11-15',
          '--repo',
          'acme/app',
          '--projects',
          '/p',
        ],
        NOW,
      ),
    ).toEqual({
      range: { since: '2026-11-01', until: '2026-11-15' },
      repo: 'acme/app',
      projects: '/p',
    });
    expect(parseMetricsArgs(['--since', '2026-11-01'], NOW)?.range).toEqual({
      since: '2026-11-01',
      until: '2026-11-28',
    });
  });

  test('refuses bad input', () => {
    for (const args of [
      ['--days', '0'],
      ['--days', 'x'],
      ['--days', '7', '--since', '2026-11-01'],
      ['--until', '2026-11-01'],
      ['--since', '2026-02-30'],
      ['--since', '2026-11-10', '--until', '2026-11-01'],
      ['--repo', 'app'],
      ['--repo', 'acme/app; rm -rf /'],
      ['--days'],
      ['--days', '7', '--days', '8'],
      ['--other', 'x'],
    ])
      expect(parseMetricsArgs(args, NOW)).toBeUndefined();
  });
});

describe('metrics', () => {
  test('prints every table from recorded gh output and transcripts, numbers only', async () => {
    const result = await runMetrics(
      ['--projects', await projects(), '--repo', 'acme/app'],
      await ghOnPath(0),
    );
    expect(result.errors).toEqual([]);
    expect(result.code).toBe(0);
    const out = result.lines.join('\n');
    expect(out).toContain(
      'loopfactory metrics 2026-11-01 .. 2026-11-28: 2 transcripts read, 0 skipped',
    );
    expect(out).toContain('Review rounds per PR (6 merged, 3 reviewed)');
    expect(out).toMatch(/#21\s+2\s+1/);
    expect(out).toMatch(/#22\s+1\s+0/);
    expect(out).toMatch(/#26\s+1\s+0/);
    expect(out).toContain('Escaped defects per cause (4 fix PRs)');
    expect(out).toMatch(/#21\s+#22 #23\s+2/);
    expect(out).toMatch(/#20\s+#23\s+1/);
    expect(out).toMatch(/missing\s+#24\s+1/);
    expect(out).toMatch(/unknown\s+#25\s+1/);
    expect(out).toContain('taken 1 of 2 (50.0 %), open 1');
    expect(out).toContain('not taken in #21');
    expect(out).toMatch(/app\s+feat\/1-thing-t1\s+#21\s+2,100/);
    expect(out).toMatch(/app\s+unknown\s+105/);
    // read 1900 of input 1900 + 190 + 10 = 2100
    expect(out).toContain('Prompt-cache hit rate: 90.5 %');
    expect(out).toMatch(/reviewer\s+100\.0 %/);
    expect(out).toMatch(/main\s+81\.8 %/);
    expect(out).toMatch(/aaaaaaaa app\s+95\.0 %/);
    expect(out).toMatch(/bbbbbbbb app\s+0\.0 %/);
    expect(out).toMatch(/2026-11-20\s+95\.0 %/);
    expect(out).not.toContain('2026-10-01');
    for (const marker of [
      SECRET,
      'PRIVATE-BODY-MARKER',
      'PRIVATE-TITLE-MARKER',
    ])
      expect(out).not.toContain(marker);
  });

  test('still prints the token tables when gh fails, and exits 1', async () => {
    const result = await runMetrics(
      ['--projects', await projects()],
      await ghOnPath(1),
    );
    expect(result.code).toBe(1);
    const out = result.lines.join('\n');
    expect(out).toContain(
      'PR numbers unavailable: gh api graphql failed (exit 1)',
    );
    expect(out).not.toContain('Bad credentials');
    expect(out).toContain('Prompt-cache hit rate: 90.5 %');
  });

  test('prints the usage on bad arguments', async () => {
    const result = await runMetrics(['--days', '0'], {});
    expect(result.code).toBe(2);
    expect(result.errors[0]).toStartWith('usage: loopfactory metrics');
  });

  test('reports an empty range', async () => {
    const result = await runMetrics(
      [
        '--projects',
        await temp(),
        '--since',
        '2026-01-01',
        '--until',
        '2026-01-02',
      ],
      await ghOnPath(0),
    );
    expect(result.lines.join('\n')).toContain(
      'Prompt-cache hit rate: - (cache read 0',
    );
    expect(result.lines.join('\n')).toContain(
      'Tokens per task (repo and branch)\n  none',
    );
  });
});
