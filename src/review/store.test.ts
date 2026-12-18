import { afterAll, describe, expect, test } from 'bun:test';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAnswered, latestOf, parseAnswer } from './answers.ts';
import { reviewConfig } from './config.ts';
import {
  appendAnswer,
  listRounds,
  readAnswers,
  readRound,
  writeRound,
} from './store.ts';
import type { ReviewRound } from './types.ts';

const repo = mkdtempSync(join(tmpdir(), 'lf-test-review-store-'));
const config = reviewConfig({ root: 'review' }, repo);
afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

function answer(question: string, favourite: string | null, at: number) {
  const parsed = parseAnswer(
    { round: 'r1', question, favourite },
    new Date(Date.UTC(2026, 10, 12, 0, 0, at)),
  );
  if (parsed === undefined) throw new Error('fixture answer did not parse');
  return parsed;
}

describe('answers', () => {
  test('appending keeps every line and the latest per question wins', async () => {
    appendAnswer(config, answer('q1', 'A', 1));
    appendAnswer(config, answer('q2', 'B', 2));
    appendAnswer(config, answer('q1', 'C', 3));
    appendFileSync(config.answersFile, '{"torn":\n');
    const all = await readAnswers(config);
    expect(all.map((a) => a.favourite)).toEqual(['A', 'B', 'C']);
    expect(readFileSync(config.answersFile, 'utf8').split('\n')).toHaveLength(
      5,
    );
    const latest = latestOf(all, 'r1');
    expect(latest.q1?.favourite).toBe('C');
    expect(latest.q2?.favourite).toBe('B');
    expect(latestOf(all, 'other')).toEqual({});
  });

  test('parseAnswer needs round and question and cleans the rest', () => {
    expect(parseAnswer({ question: 'q' })).toBeUndefined();
    expect(parseAnswer('x')).toBeUndefined();
    const parsed = parseAnswer({
      round: 'r',
      question: 'q',
      favourite: 3,
      alsoGood: ['a', 1],
      comment: 'x'.repeat(5000),
      skipped: 'yes',
    });
    expect(parsed?.favourite).toBeNull();
    expect(parsed?.alsoGood).toEqual(['a']);
    expect(parsed?.comment).toHaveLength(4000);
    expect(parsed?.skipped).toBe(false);
  });

  test('isAnswered counts a verdict, a skip or a comment', () => {
    const empty = answer('q', null, 0);
    expect(isAnswered(undefined)).toBe(false);
    expect(isAnswered(empty)).toBe(false);
    expect(isAnswered({ ...empty, skipped: true })).toBe(true);
    expect(isAnswered({ ...empty, comment: 'too dark' })).toBe(true);
    expect(isAnswered({ ...empty, bad: ['A'] })).toBe(true);
  });
});

describe('rounds', () => {
  const round: ReviewRound = {
    id: 'r1',
    title: 'Round one',
    order: 5,
    questions: [
      { id: 'q1', title: 'Q1', options: [] },
      { id: 'q2', title: 'Q2', options: [] },
      { id: 'q3', title: 'Q3', options: [] },
    ],
  };

  test('lists rounds by order with their answered count', async () => {
    await writeRound(config, round);
    await writeRound(config, { ...round, id: 'r0', order: 50 });
    writeFileSync(join(config.roundsDir, 'broken.json'), '{');
    expect(await listRounds(config)).toEqual([
      { id: 'r1', order: 5, title: 'Round one', questions: 3, answered: 2 },
      { id: 'r0', order: 50, title: 'Round one', questions: 3, answered: 0 },
    ]);
  });

  test('refuses invalid ids', async () => {
    expect(await readRound(config, '../answers')).toBeUndefined();
    expect(await readRound(config, 'missing')).toBeUndefined();
  });

  test('an evolve question gets its first generation once', async () => {
    await writeRound(config, {
      id: 'evo',
      title: 'Evolve',
      questions: [
        {
          id: 'body',
          title: 'Body',
          type: 'evolve',
          pageUrl: 'http://127.0.0.1:3160/lab',
          base: { height: 1 },
          spec: { numeric: { height: { step: 0.2 } } },
          seed: 7,
        },
      ],
    });
    const first = await readRound(config, 'evo');
    const again = await readRound(config, 'evo');
    expect(first?.questions[0]?.options).toHaveLength(4);
    expect(again?.questions[0]?.options).toEqual(
      first?.questions[0]?.options ?? [],
    );
  });
  test('an evolve question with a non-integer count is not a round', async () => {
    await writeRound(config, {
      id: 'evo-bad',
      title: 'Evolve',
      questions: [
        {
          id: 'body',
          title: 'Body',
          type: 'evolve',
          pageUrl: 'http://127.0.0.1:3160/lab',
          base: { height: 1 },
          spec: { numeric: { height: { step: 0.2 } } },
          count: 2.5,
        },
      ],
    });
    expect(await readRound(config, 'evo-bad')).toBeUndefined();
  });

  function clipRound(id: string, video: string): ReviewRound {
    return {
      id,
      title: 'Clips',
      questions: [
        {
          id: 'walk',
          title: 'Walk cycle',
          options: [
            { id: 'A', label: 'A', video, image: '/abs/walk-A.png' },
            { id: 'B', label: 'B', image: '/abs/walk-B.png' },
          ],
        },
      ],
    };
  }

  test('an option with a .webm or .mp4 video keeps it and its poster', async () => {
    for (const video of ['/abs/walk-A.webm', '/abs/walk-A.MP4']) {
      await writeRound(config, clipRound('clips', video));
      expect(await readRound(config, 'clips')).toEqual(
        clipRound('clips', video),
      );
    }
  });

  test('an option video that is not an absolute clip path is not a round', async () => {
    for (const video of ['/abs/walk-A.png', 'walk-A.webm', '/abs/walk-A']) {
      await writeRound(config, clipRound('clips-bad', video));
      expect(await readRound(config, 'clips-bad')).toBeUndefined();
    }
    writeFileSync(
      join(config.roundsDir, 'clips-num.json'),
      JSON.stringify({
        id: 'clips-num',
        title: 'Clips',
        questions: [
          { id: 'q', title: 'Q', options: [{ id: 'A', label: 'A', video: 3 }] },
        ],
      }),
    );
    expect(await readRound(config, 'clips-num')).toBeUndefined();
  });
});

describe('manifests that are no rounds', () => {
  test('are skipped by the list and read as no round', async () => {
    writeFileSync(join(config.roundsDir, 'null-round.json'), 'null');
    writeFileSync(
      join(config.roundsDir, 'null-option.json'),
      JSON.stringify({
        title: 'x',
        questions: [{ id: 'q', title: 'q', options: [null] }],
      }),
    );
    writeFileSync(
      join(config.roundsDir, 'null-question.json'),
      JSON.stringify({ title: 'x', questions: [null] }),
    );
    const ids = (await listRounds(config)).map((round) => round.id);
    for (const id of ['null-round', 'null-option', 'null-question']) {
      expect(ids).not.toContain(id);
      expect(await readRound(config, id)).toBeUndefined();
    }
  });
});
