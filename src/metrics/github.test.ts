import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import {
  GhError,
  causes,
  isFixTitle,
  mergedPullRequests,
  recommendations,
  reviewRounds,
} from './github.ts';
import type { MergedPr } from './github.ts';

/** Recorded `gh api graphql --jq '.data.search.nodes[]'` output, scrubbed. */
const RECORDED = join(import.meta.dir, 'fixtures', 'gh-merged-prs.jsonl');
const RANGE = { since: '2026-11-01', until: '2026-11-28' };

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** A `gh` on PATH that logs its arguments and prints `stdout`, or fails. */
async function stubGh(
  stdout: string,
  code = 0,
): Promise<{ env: Record<string, string | undefined>; argsFile: string }> {
  const dir = await testTempDir('metrics-gh-');
  made.push(dir);
  const output = join(dir, 'output.txt');
  const argsFile = join(dir, 'args.txt');
  await writeFile(output, stdout);
  await writeFile(
    join(dir, 'gh'),
    [
      '#!/bin/sh',
      `for arg in "$@"; do printf '%s\\n' "$arg" >> '${argsFile}'; done`,
      code === 0 ? `cat '${output}'` : `echo 'HTTP 401' >&2; exit ${code}`,
      '',
    ].join('\n'),
  );
  await chmod(join(dir, 'gh'), 0o755);
  return {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
    argsFile,
  };
}

function pr(overrides: Partial<MergedPr> = {}): MergedPr {
  return {
    number: 1,
    title: 'feat: x',
    body: '',
    branch: 'feat/x',
    author: 'dev',
    reviews: [],
    commits: [],
    ...overrides,
  };
}

describe('mergedPullRequests', () => {
  test('reads the recorded search output, sorted by number', async () => {
    const gh = await stubGh(await readFile(RECORDED, 'utf8'));
    const prs = await mergedPullRequests(RANGE, {
      cwd: tmpdir(),
      env: gh.env,
    });
    expect(prs.map((found) => found.number)).toEqual([21, 22, 23, 24, 25, 26]);
    expect(prs[0]).toMatchObject({
      branch: 'feat/1-thing-t1',
      author: 'dev',
      commits: [
        Date.parse('2026-11-01T09:00:00Z'),
        Date.parse('2026-11-02T12:00:00Z'),
      ],
    });
    expect(prs[0]?.reviews).toHaveLength(4);
  });

  test('searches the merged PRs of the range in this repo or the given one', async () => {
    const gh = await stubGh('');
    await mergedPullRequests(RANGE, { cwd: tmpdir(), env: gh.env });
    await mergedPullRequests(RANGE, {
      cwd: tmpdir(),
      env: gh.env,
      repo: 'acme/app',
    });
    const args = await readFile(gh.argsFile, 'utf8');
    expect(args).toContain(
      'q=repo:{owner}/{repo} is:pr is:merged merged:2026-11-01..2026-11-28',
    );
    expect(args).toContain(
      'q=repo:acme/app is:pr is:merged merged:2026-11-01..2026-11-28',
    );
    expect(args).toContain('--paginate');
  });

  test('throws a GhError without gh output when gh fails', async () => {
    const gh = await stubGh('', 1);
    const failed = await mergedPullRequests(RANGE, {
      cwd: tmpdir(),
      env: gh.env,
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(GhError);
    expect(failed).toHaveProperty('message', 'gh api graphql failed (exit 1)');
  });
});

describe('isFixTitle', () => {
  test('matches fix headers with and without scope or bang', () => {
    expect(isFixTitle('fix: a')).toBe(true);
    expect(isFixTitle('fix(app): a')).toBe(true);
    expect(isFixTitle('fix(app)!: a')).toBe(true);
    expect(isFixTitle('feat: fix a')).toBe(false);
    expect(isFixTitle('fixup: a')).toBe(false);
  });
});

describe('causes', () => {
  test('reads one or several PRs, or unknown, from whole lines', () => {
    expect(causes('text\nCaused-by: #21\n')).toEqual([21]);
    expect(causes('Caused-by: #21, #20\ncaused-by: `#21`')).toEqual([21, 20]);
    expect(causes('  Caused-by: unknown')).toEqual(['unknown']);
  });

  test('ignores lines that are not a valid Caused-by line', () => {
    expect(causes('')).toEqual([]);
    expect(causes('Caused-by: somebody')).toEqual([]);
    expect(causes('Caused-by: #21 and more')).toEqual([]);
    expect(causes('see Caused-by: #21')).toEqual([]);
    expect(causes('Caused-by:')).toEqual([]);
  });
});

describe('reviewRounds', () => {
  const at = (time: string): number => Date.parse(time);

  test('is zero without reviews by others', () => {
    expect(
      reviewRounds(
        pr({ reviews: [{ author: 'dev', submittedAt: at('2026-11-02') }] }),
      ),
    ).toEqual({ rounds: 0, commitsAfterFirstReview: 0 });
  });

  test('counts reviews separated by commits as rounds', () => {
    const reviewed = pr({
      reviews: [
        { author: 'bot', submittedAt: at('2026-11-03T00:00:00Z') },
        { author: 'bot', submittedAt: at('2026-11-02T00:00:00Z') },
        { author: 'bot', submittedAt: at('2026-11-02T01:00:00Z') },
      ],
      commits: [
        at('2026-11-01T00:00:00Z'),
        at('2026-11-02T12:00:00Z'),
        at('2026-11-02T13:00:00Z'),
      ],
    });
    expect(reviewRounds(reviewed)).toEqual({
      rounds: 2,
      commitsAfterFirstReview: 2,
    });
  });
});

describe('reviewRounds with reviewer-agent runs', () => {
  const at = (time: string): number => Date.parse(time);

  test('counts reviewer runs separated by commits as rounds, without GitHub reviews', () => {
    const reviewed = pr({
      commits: [
        at('2026-11-01T00:00:00Z'),
        at('2026-11-01T02:00:00Z'),
        at('2026-11-01T04:00:00Z'),
      ],
    });
    const runs = [
      at('2026-11-01T01:00:00Z'),
      at('2026-11-01T01:30:00Z'),
      at('2026-11-01T03:00:00Z'),
    ];
    expect(reviewRounds(reviewed, runs)).toEqual({
      rounds: 2,
      commitsAfterFirstReview: 2,
    });
  });

  test('a reviewer run and a GitHub review with no commit between are one round', () => {
    const reviewed = pr({
      reviews: [{ author: 'bot', submittedAt: at('2026-11-01T02:00:00Z') }],
      commits: [at('2026-11-01T00:00:00Z'), at('2026-11-01T03:00:00Z')],
    });
    expect(reviewRounds(reviewed, [at('2026-11-01T01:00:00Z')])).toEqual({
      rounds: 1,
      commitsAfterFirstReview: 1,
    });
  });
});

describe('recommendations', () => {
  test('counts decisions in the Findings only', () => {
    const body = [
      '## Summary',
      'recommended: A, chosen: B',
      '### Findings',
      '- [high] a: recommended: A, chosen: A',
      '- [medium] b: recommended: `B`, chosen: `c`',
      '- [medium] c: recommended: b, chosen: B',
      '- [low] d: recommended: A',
      '## Handoff',
      'recommended: Z, chosen: Y',
    ].join('\n');
    expect(recommendations(body)).toEqual({ taken: 2, notTaken: 1, open: 1 });
  });

  test('is all zero without a Findings section', () => {
    expect(recommendations('recommended: A, chosen: B')).toEqual({
      taken: 0,
      notTaken: 0,
      open: 0,
    });
  });
});
