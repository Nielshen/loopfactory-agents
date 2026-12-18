import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draftRound } from './new-round.ts';

const folder = mkdtempSync(join(tmpdir(), 'lf-test-review-new-round-'));
for (const name of [
  'card-A-dark-mode.png',
  'card-B-dark-mode.png',
  'card-C-dark-mode.jpg',
  'compare-dark-mode.png',
  'compose-wide.png',
  'button-round.png',
  'button-square.webp',
  'lonely-A.png',
  'notes.txt',
  'single.png',
  'intro-A-side.png',
  'intro-A-side.webm',
  'intro-B-side.mp4',
  'intro-C-side.webm',
  'compare-side.webm',
])
  writeFileSync(join(folder, name), '');
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe('draftRound', () => {
  const round = draftRound('r-test', folder, readdirSync(folder));

  test('groups images by key into questions of 2–6 options', () => {
    expect(round.id).toBe('r-test');
    expect(round.questions.map((q) => q.id)).toEqual([
      'button',
      'card-dark-mode',
      'intro-side',
    ]);
  });

  test('a single-letter token is the variant, else the last token', () => {
    const [button, card] = round.questions;
    expect(card?.options?.map((o) => o.id)).toEqual(['A', 'B', 'C']);
    expect(card?.options?.[0]?.image).toBe(
      join(folder, 'card-A-dark-mode.png'),
    );
    expect(button?.options?.map((o) => o.id)).toEqual(['round', 'square']);
  });

  test('context images attach where all their tokens are in the key', () => {
    const [button, card] = round.questions;
    expect(card?.contextImages).toEqual([
      join(folder, 'compare-dark-mode.png'),
    ]);
    expect(button?.contextImages).toBeUndefined();
  });

  test('groups of one image are left out', () => {
    const ids = round.questions
      .flatMap((q) => q.options ?? [])
      .map((o) => o.id);
    expect(ids).not.toContain('lonely');
    expect(round.questions.some((q) => q.id === 'lonely')).toBe(false);
  });

  test('clips become video options; an image of the same stem is the poster', () => {
    const intro = round.questions.find((q) => q.id === 'intro-side');
    expect(intro?.options).toEqual([
      {
        id: 'A',
        label: 'A',
        image: join(folder, 'intro-A-side.png'),
        video: join(folder, 'intro-A-side.webm'),
      },
      { id: 'B', label: 'B', video: join(folder, 'intro-B-side.mp4') },
      { id: 'C', label: 'C', video: join(folder, 'intro-C-side.webm') },
    ]);
  });

  test('a clip is never a context image', () => {
    const intro = round.questions.find((q) => q.id === 'intro-side');
    expect(intro?.contextImages).toBeUndefined();
  });
});
