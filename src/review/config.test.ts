import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PORT,
  parseReviewSection,
  reviewConfig,
  reviewRoot,
} from './config.ts';

function base(): string {
  return realpathSync(
    mkdtempSync(path.join(tmpdir(), 'lf-test-review-config-')),
  );
}

describe('parseReviewSection', () => {
  test('gives the defaults for a missing section', () => {
    expect(parseReviewSection(undefined)).toEqual({});
  });

  test('keeps a valid section', () => {
    expect(
      parseReviewSection({ port: 4000, root: 'r', mediaRoots: ['/a'] }),
    ).toEqual({ port: 4000, root: 'r', mediaRoots: ['/a'] });
  });

  test('refuses a bad port, root or media root', () => {
    expect(() => parseReviewSection({ port: 0 })).toThrow('review.port');
    expect(() => parseReviewSection({ port: 70_000 })).toThrow('review.port');
    expect(() => parseReviewSection({ root: '' })).toThrow('review.root');
    expect(() => parseReviewSection({ mediaRoots: ['rel'] })).toThrow(
      'review.mediaRoots',
    );
    expect(() => parseReviewSection('x')).toThrow('review must be an object');
  });
});

describe('reviewConfig', () => {
  test('defaults to tmp/review below the checkout and creates rounds/', () => {
    const dir = base();
    const config = reviewConfig({}, dir);
    expect(config.port).toBe(DEFAULT_PORT);
    expect(config.root).toBe(path.join(dir, 'tmp', 'review'));
    expect(existsSync(config.roundsDir)).toBe(true);
    expect(config.answersFile).toBe(path.join(config.root, 'answers.jsonl'));
    expect(config.imageRoots).toEqual([config.root, path.join(dir, 'tmp')]);
  });

  test('takes a relative root and existing absolute media roots only', () => {
    const dir = base();
    const media = path.join(dir, 'media');
    mkdirSync(media);
    const config = reviewConfig(
      {
        root: 'own',
        port: 4001,
        mediaRoots: [media, path.join(dir, 'missing')],
      },
      dir,
    );
    expect(config.port).toBe(4001);
    expect(config.root).toBe(path.join(dir, 'own'));
    expect(config.imageRoots).toContain(media);
    expect(config.imageRoots).not.toContain(path.join(dir, 'missing'));
  });

  test('refuses a filesystem root', () => {
    expect(() => reviewConfig({ root: '/' }, base())).toThrow(
      'filesystem root',
    );
    expect(() => reviewConfig({ mediaRoots: ['/'] }, base())).toThrow(
      'filesystem root',
    );
  });

  test('resolves the root without creating it', () => {
    expect(reviewRoot({ root: 'x' }, '/repo')).toBe('/repo/x');
    expect(reviewRoot({}, '/repo')).toBe('/repo/tmp/review');
  });
});
