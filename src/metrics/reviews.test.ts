import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineReviewRuns, scanReviewRuns } from './reviews.ts';

const SECRET = 'PROMPT-TEXT-MARKER';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function agentCall(
  id: string,
  subagentType: string,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    type: 'assistant',
    uuid: `uuid-${id}`,
    sessionId: 'aaaaaaaa-0000-4000-8000-000000000000',
    cwd: '/nonexistent-reviews-test/app',
    gitBranch: 'feat/1-thing',
    timestamp: '2026-11-20T10:00:00.000Z',
    message: {
      content: [
        {
          type: 'tool_use',
          id,
          name: 'Agent',
          input: { subagent_type: subagentType, prompt: SECRET },
        },
      ],
    },
    ...extra,
  });
}

describe('lineReviewRuns', () => {
  test('finds a reviewer-agent call with its branch, working directory and time', () => {
    expect(lineReviewRuns(agentCall('t1', 'loopfactory:reviewer'))).toEqual([
      {
        key: 'tool:t1',
        branch: 'feat/1-thing',
        cwd: '/nonexistent-reviews-test/app',
        time: Date.parse('2026-11-20T10:00:00.000Z'),
      },
    ]);
    expect(lineReviewRuns(agentCall('t2', 'reviewer'))).toHaveLength(1);
  });

  test('skips other agents, eval runs and lines without a time', () => {
    expect(lineReviewRuns(agentCall('t1', 'implementer'))).toEqual([]);
    expect(lineReviewRuns(agentCall('t1', 'code-reviewer-x'))).toEqual([]);
    expect(
      lineReviewRuns(
        agentCall('t1', 'reviewer', { cwd: '/tmp/loopfactory-eval-1/run' }),
      ),
    ).toEqual([]);
    expect(
      lineReviewRuns(agentCall('t1', 'reviewer', { timestamp: 'never' })),
    ).toEqual([]);
  });
});

describe('scanReviewRuns', () => {
  test('counts each call once across files and never keeps prompt text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-reviews-'));
    made.push(dir);
    const lines = [agentCall('t1', 'reviewer'), agentCall('t2', 'reviewer')];
    await writeFile(join(dir, 'a.jsonl'), lines.join('\n'));
    await writeFile(join(dir, 'b.jsonl'), lines[0] ?? '');
    const scan = await scanReviewRuns([
      join(dir, 'a.jsonl'),
      join(dir, 'b.jsonl'),
      join(dir, 'missing.jsonl'),
    ]);
    expect(scan.runs.map((run) => run.key)).toEqual(['tool:t1', 'tool:t2']);
    expect(scan.skipped).toBe(1);
    expect(JSON.stringify(scan)).not.toContain(SECRET);
  });
});
