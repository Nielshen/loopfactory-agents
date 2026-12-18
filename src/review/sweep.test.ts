import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptanceRounds, judgeRounds, sweepRounds } from './sweep.ts';

const base = mkdtempSync(join(tmpdir(), 'lf-test-review-sweep-'));
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

/** A review root with three acceptance rounds and one look round; a fake `gh` that knows PR 7 (merged) and 8 (open). */
/** A review root: PR 7 merged and answered, 8 open, 9 merged but unanswered (an mp4 clip), a local round and a look round. */
async function fixture(name: string): Promise<{
  root: string;
  dirs: { root: string; roundsDir: string; answersFile: string };
  env: Record<string, string | undefined>;
}> {
  const root = join(base, name);
  mkdirSync(join(root, 'rounds'), { recursive: true });
  mkdirSync(join(root, 'acceptance'));
  for (const id of [
    'acceptance-pr-7-signin-abcdef0',
    'acceptance-pr-8-signin-abcdef0',
    'acceptance-pr-local-signin-abcdef0',
  ]) {
    await writeFile(join(root, 'rounds', `${id}.json`), '{}');
    await writeFile(join(root, 'acceptance', `${id}.webm`), 'clip');
  }
  await writeFile(
    join(root, 'rounds', 'acceptance-pr-9-signin-abcdef0.json'),
    '{}',
  );
  await writeFile(
    join(root, 'acceptance', 'acceptance-pr-9-signin-abcdef0.mp4'),
    'clip',
  );
  await writeFile(join(root, 'rounds', 'button-looks.json'), '{}');
  await writeFile(
    join(root, 'answers.jsonl'),
    ['7', '8', 'local']
      .map((pr) =>
        JSON.stringify({
          round: `acceptance-pr-${pr}-signin-abcdef0`,
          question: 'video',
          favourite: 'clip',
          alsoGood: [],
          bad: [],
          comment: '',
          skipped: false,
          timestamp: '2026-01-01T00:00:00.000Z',
        }),
      )
      .join('\n'),
  );
  const bin = join(root, 'bin');
  mkdirSync(bin);
  await writeFile(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      'case "$3" in',
      `  7) echo '{"number":7,"state":"MERGED"}' ;;`,
      `  8) echo '{"number":8,"state":"OPEN"}' ;;`,
      `  9) echo '{"number":9,"state":"MERGED"}' ;;`,
      '  *) echo "could not resolve to a PullRequest" >&2; exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'gh'), 0o755);
  return {
    root,
    dirs: {
      root,
      roundsDir: join(root, 'rounds'),
      answersFile: join(root, 'answers.jsonl'),
    },
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
  };
}

function io(): {
  lines: string[];
  errors: string[];
  log: (line: string) => void;
  error: (line: string) => void;
} {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    log: (line) => lines.push(line),
    error: (line) => errors.push(line),
  };
}

describe('judgeRounds', () => {
  test('deletes answered rounds of merged and closed PRs, keeps open, unknown, local and unanswered ones', () => {
    const verdicts = judgeRounds(
      [
        'acceptance-pr-1-a-abcdef0',
        'acceptance-pr-2-a-abcdef0',
        'acceptance-pr-3-a-abcdef0',
        'acceptance-pr-4-a-abcdef0',
        'acceptance-pr-local-a-abcdef0',
        'acceptance-pr-5-a-abcdef0',
        'acceptance-pr-6-a-abcdef0',
      ],
      [
        { number: 1, state: 'MERGED' },
        { number: 2, state: 'CLOSED' },
        { number: 3, state: 'OPEN' },
        { number: 5, state: 'MERGED' },
        { number: 6, state: 'CLOSED' },
      ],
      new Set(
        [1, 2, 3, 4]
          .map((n) => `acceptance-pr-${String(n)}-a-abcdef0`)
          .concat('acceptance-pr-local-a-abcdef0'),
      ),
    );
    expect(verdicts.map((verdict) => verdict.action)).toEqual([
      'delete',
      'delete',
      'keep',
      'keep',
      'keep',
      'keep',
      'keep',
    ]);
    expect(verdicts.map((verdict) => verdict.reason)).toEqual([
      'PR #1 merged',
      'PR #2 closed',
      'open PR #3',
      'PR #4 not found',
      'no PR number',
      'not answered',
      'not answered',
    ]);
  });
});

describe('acceptanceRounds', () => {
  test('lists acceptance rounds from manifests and clips only', async () => {
    const { root } = await fixture('list');
    expect(await acceptanceRounds(root)).toEqual([
      'acceptance-pr-7-signin-abcdef0',
      'acceptance-pr-8-signin-abcdef0',
      'acceptance-pr-9-signin-abcdef0',
      'acceptance-pr-local-signin-abcdef0',
    ]);
  });

  test('a review root without folders has no rounds', async () => {
    expect(await acceptanceRounds(join(base, 'none'))).toEqual([]);
  });
});

describe('sweepRounds', () => {
  test('lists without deleting unless --apply', async () => {
    const { root, dirs, env } = await fixture('dry');
    const out = io();
    expect(await sweepRounds([], dirs, out, root, env)).toBe(0);
    expect(out.lines.join('\n')).toContain('run with --apply');
    expect(
      existsSync(join(root, 'rounds', 'acceptance-pr-7-signin-abcdef0.json')),
    ).toBe(true);
  });

  test('--apply deletes the answered round of the merged PR only, manifest and clip', async () => {
    const { root, dirs, env } = await fixture('apply');
    const out = io();
    expect(await sweepRounds(['--apply'], dirs, out, root, env)).toBe(0);
    expect(
      existsSync(join(root, 'rounds', 'acceptance-pr-7-signin-abcdef0.json')),
    ).toBe(false);
    expect(
      existsSync(
        join(root, 'acceptance', 'acceptance-pr-7-signin-abcdef0.webm'),
      ),
    ).toBe(false);
    expect(
      existsSync(join(root, 'rounds', 'acceptance-pr-8-signin-abcdef0.json')),
    ).toBe(true);
    expect(
      existsSync(
        join(root, 'rounds', 'acceptance-pr-local-signin-abcdef0.json'),
      ),
    ).toBe(true);
    expect(existsSync(join(root, 'rounds', 'button-looks.json'))).toBe(true);
    expect(
      existsSync(
        join(root, 'acceptance', 'acceptance-pr-9-signin-abcdef0.mp4'),
      ),
    ).toBe(true);
  });

  test('refuses an unknown argument', async () => {
    const out = io();
    expect(
      await sweepRounds(
        ['--force'],
        { root: base, roundsDir: base, answersFile: join(base, 'a.jsonl') },
        out,
        base,
        process.env,
      ),
    ).toBe(2);
    expect(out.errors.join('\n')).toContain('usage');
  });
});
