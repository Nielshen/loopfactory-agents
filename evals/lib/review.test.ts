/** The reviewer graders over hand-written review files: no model, no runner. */
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { falseAlarm, missedBug, readReviews } from './review.ts';

async function workspace(review?: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-review-grader-'));
  if (review !== undefined) {
    await mkdir(join(dir, '.loopfactory', 'reviews', 'feat', 'x'), {
      recursive: true,
    });
    await writeFile(
      join(dir, '.loopfactory', 'reviews', 'feat', 'x', 'review.json'),
      typeof review === 'string' ? review : JSON.stringify(review),
    );
  }
  return dir;
}

const finding = (
  file: string,
  line: unknown,
  severity: string,
  problem = 'off-by-one offset',
) => ({ file, line, severity, problem, fix: 'f' });
const planted = {
  file: 'src/list.ts',
  lines: [11, 11] as const,
  problem: /offset/i,
};
const review = (findings: unknown, verdict = 'request-changes') => ({
  branch: 'feat/x',
  base: 'main',
  verdict,
  findings,
});

describe('reviewer graders', () => {
  test('a high or medium finding near the planted line that names the bug finds it', async () => {
    const found = readReviews(
      await workspace(review([finding('./src/list.ts', 13, 'High')])),
    );
    expect(found[0]?.path).toBe('.loopfactory/reviews/feat/x/review.json');
    expect(missedBug(found, planted)).toBeUndefined();
  });

  test('a low finding, another line, another file or another problem misses it', async () => {
    for (const entry of [
      finding('src/list.ts', 11, 'low'),
      finding('src/list.ts', 20, 'high'),
      finding('src/other.ts', 11, 'high'),
      finding('src/list.ts', 11, 'medium', 'missing tests'),
    ])
      expect(
        missedBug(readReviews(await workspace(review([entry]))), planted),
      ).toContain('no high or medium finding');
  });

  test('no review, an unreadable one or a dropped entry fails both graders', async () => {
    expect(missedBug(readReviews(await workspace()), planted)).toBe(
      'no review.json was written',
    );
    const broken = readReviews(await workspace('not json'));
    expect(missedBug(broken, planted)).toContain('is not a review');
    expect(falseAlarm(broken)).toContain('is not a review');
    expect(
      falseAlarm(readReviews(await workspace({ findings: 'none' }))),
    ).toContain('is not a review');
    for (const entry of [
      finding('a.py', '12-14', 'high'),
      { line: 3, severity: 'high', problem: 'p' },
      finding('a.py', 3, 'critical'),
    ])
      expect(
        falseAlarm(readReviews(await workspace(review([entry], 'approve')))),
      ).toContain('finding(s) without file');
    expect(falseAlarm([])).toBe('no review.json was written');
  });

  test('a review outside the contract path is not read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-review-grader-'));
    await writeFile(join(dir, 'review.json'), JSON.stringify(review([])));
    expect(readReviews(dir)).toEqual([]);
  });

  test('a clean change passes when it is approved with low findings only', async () => {
    expect(
      falseAlarm(
        readReviews(
          await workspace(review([finding('a.py', 3, 'low')], 'Approve')),
        ),
      ),
    ).toBeUndefined();
    expect(
      falseAlarm(
        readReviews(
          await workspace(review([finding('a.py', 3, 'medium')], 'approve')),
        ),
      ),
    ).toContain('false alarms: a.py:3 medium');
    expect(falseAlarm(readReviews(await workspace(review([]))))).toContain(
      'verdict request-changes, expected approve',
    );
  });
});
