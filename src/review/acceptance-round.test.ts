import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draftReview, reviewUrl } from './acceptance-round.ts';
import { reviewConfig } from './config.ts';
import { mediaInside } from './guard.ts';
import { listRounds, readRound } from './store.ts';

const base = realpathSync(
  mkdtempSync(join(tmpdir(), 'lf-test-acceptance-review-')),
);
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const sentences = [
  { title: '1. The app opens.', status: 'passed' },
  {
    title: '2. The visitor sees a sign-in button.',
    status: 'failed',
    message:
      'the visitor should have seen a sign-in button\nDiagnostics:\nmore',
  },
];

describe('draftReview', () => {
  test('a round in the review root shows the copied clip with the sentences', async () => {
    const worktree = join(base, 'worktree');
    const recorded = join(base, 'demo.webm');
    writeFileSync(recorded, 'clip');
    const config = reviewConfig(
      { root: join(base, 'review'), port: 3999 },
      worktree,
    );
    const review = await draftReview(config, {
      file: recorded,
      slug: 'demo',
      pr: 12,
      sha: 'abcdef0123',
      sentences,
    });
    expect(review.id).toBe('acceptance-pr-12-demo-abcdef0');
    expect(review.url).toBe(
      'http://127.0.0.1:3999/#/r/acceptance-pr-12-demo-abcdef0/1',
    );
    expect(review.clip).toBe(
      join(config.root, 'acceptance', `${review.id}.webm`),
    );
    expect(await readFile(review.clip, 'utf8')).toBe('clip');
    // The app serves the copy: it lies inside an image root.
    expect(mediaInside(review.clip, config.imageRoots)?.type).toBe(
      'video/webm',
    );

    const round = await readRound(config, review.id);
    expect(round?.title).toContain('demo');
    const [question] = round?.questions ?? [];
    expect(question?.title).toBe('Does the video show the sentences?');
    expect(question?.context).toBe(
      '1. The app opens. — passed\n2. The visitor sees a sign-in button. — failed: the visitor should have seen a sign-in button',
    );
    expect(question?.options?.map((o) => o.video)).toEqual([review.clip]);
    expect((await listRounds(config)).map((r) => r.id)).toContain(review.id);
  });

  test('a second run of the same commit replaces the round', async () => {
    const recorded = join(base, 'again.webm');
    writeFileSync(recorded, 'first');
    const config = reviewConfig({ root: join(base, 'review2') }, base);
    const input = {
      file: recorded,
      slug: 'demo',
      pr: undefined,
      sha: 'abcdef0',
      sentences,
    };
    await draftReview(config, input);
    writeFileSync(recorded, 'second');
    const review = await draftReview(config, input);
    expect(review.id).toBe('acceptance-pr-local-demo-abcdef0');
    expect(await readFile(review.clip, 'utf8')).toBe('second');
    expect((await listRounds(config)).map((r) => r.id)).toEqual([review.id]);
  });
});

describe('reviewUrl', () => {
  test('the round’s first question on 127.0.0.1', () => {
    expect(reviewUrl(3170, 'acceptance-pr-1-a-abcdef0')).toBe(
      'http://127.0.0.1:3170/#/r/acceptance-pr-1-a-abcdef0/1',
    );
  });
});

describe('draftReview clip formats', () => {
  test('keeps an mp4 recording an mp4 and refuses other files', async () => {
    const config = reviewConfig({ root: join(base, 'review3') }, base);
    const input = { slug: 'demo', pr: 4, sha: 'abcdef0', sentences };
    const mp4 = join(base, 'device.mp4');
    writeFileSync(mp4, 'clip');
    const review = await draftReview(config, { ...input, file: mp4 });
    expect(review.clip.endsWith('acceptance-pr-4-demo-abcdef0.mp4')).toBe(true);
    const round = await readRound(config, review.id);
    expect(round?.questions[0]?.options?.[0]?.label).toBe(
      'acceptance/demo.spec.ts',
    );
    const gif = join(base, 'still.gif');
    writeFileSync(gif, 'gif');
    const refused = await draftReview(config, { ...input, file: gif }).then(
      () => '',
      (error: unknown) => String(error),
    );
    expect(refused).toContain('must be .webm or .mp4');
  });
});
