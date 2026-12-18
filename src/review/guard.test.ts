import { afterAll, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  byteRange,
  isInside,
  isLocalHost,
  isLocalUrl,
  isRoundId,
  isVideoFile,
  mediaInside,
} from './guard.ts';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'lf-test-review-guard-')));
const root = join(base, 'root');
const outside = join(base, 'outside');
mkdirSync(join(root, 'sub'), { recursive: true });
mkdirSync(outside);
writeFileSync(join(root, 'sub', 'a.png'), 'png');
writeFileSync(join(root, 'sub', 'intro.webm'), 'webm');
writeFileSync(join(root, 'sub', 'walk.MP4'), 'mp4');
writeFileSync(join(root, 'notes.txt'), 'text');
writeFileSync(join(outside, 'secret.webm'), 'webm');
symlinkSync(join(outside, 'secret.webm'), join(root, 'link.webm'));
symlinkSync(join(root, 'notes.txt'), join(root, 'notes.mp4'));
writeFileSync(join(outside, 'secret.png'), 'png');
symlinkSync(join(outside, 'secret.png'), join(root, 'link.png'));
symlinkSync(join(root, 'notes.txt'), join(root, 'notes.png'));
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('mediaInside', () => {
  const roots = [root];

  test('serves an image inside a root', () => {
    expect(mediaInside(join(root, 'sub', 'a.png'), roots)).toEqual({
      file: join(root, 'sub', 'a.png'),
      type: 'image/png',
    });
  });

  test('refuses .. traversal out of the root', () => {
    expect(
      mediaInside(`${root}/sub/../../outside/secret.png`, roots),
    ).toBeUndefined();
  });

  test('refuses encoded traversal, which stays a literal name', () => {
    expect(
      mediaInside(`${root}/%2e%2e/outside/secret.png`, roots),
    ).toBeUndefined();
    expect(
      mediaInside(`${root}/..%2foutside/secret.png`, roots),
    ).toBeUndefined();
  });

  test('refuses a file outside every root and a link pointing out', () => {
    expect(mediaInside(join(outside, 'secret.png'), roots)).toBeUndefined();
    expect(mediaInside(join(root, 'link.png'), roots)).toBeUndefined();
  });

  test('refuses a root that only shares a prefix', () => {
    expect(
      mediaInside(join(outside, 'secret.png'), [`${base}/out`]),
    ).toBeUndefined();
  });

  test('refuses non-images, relative paths, missing files and NUL bytes', () => {
    expect(mediaInside(join(root, 'notes.txt'), roots)).toBeUndefined();
    expect(mediaInside(join(root, 'notes.png'), roots)).toBeUndefined();
    expect(mediaInside('sub/a.png', roots)).toBeUndefined();
    expect(mediaInside(join(root, 'missing.png'), roots)).toBeUndefined();
    expect(mediaInside(`${root}/sub/a.png\0.png`, roots)).toBeUndefined();
  });

  test('serves .webm and .mp4 clips inside a root with their type', () => {
    expect(mediaInside(join(root, 'sub', 'intro.webm'), roots)).toEqual({
      file: join(root, 'sub', 'intro.webm'),
      type: 'video/webm',
    });
    expect(mediaInside(join(root, 'sub', 'walk.MP4'), roots)).toEqual({
      file: join(root, 'sub', 'walk.MP4'),
      type: 'video/mp4',
    });
  });

  test('refuses clips outside the root, behind links or not clips at all', () => {
    expect(mediaInside(join(outside, 'secret.webm'), roots)).toBeUndefined();
    expect(mediaInside(join(root, 'link.webm'), roots)).toBeUndefined();
    expect(mediaInside(join(root, 'notes.mp4'), roots)).toBeUndefined();
    expect(
      mediaInside(`${root}/sub/../../outside/secret.webm`, roots),
    ).toBeUndefined();
    expect(mediaInside('sub/intro.webm', roots)).toBeUndefined();
  });

  test('isVideoFile knows .webm and .mp4 only', () => {
    expect(isVideoFile('/a/intro.webm')).toBe(true);
    expect(isVideoFile('/a/walk.Mp4')).toBe(true);
    for (const name of ['/a/walk.png', '/a/walk.mov', '/a/webm', 'walk'])
      expect(isVideoFile(name)).toBe(false);
  });

  test('isInside accepts the root itself', () => {
    expect(isInside(root, roots)).toBe(true);
    expect(isInside(base, roots)).toBe(false);
  });

  test('isInside handles a root with a trailing separator', () => {
    expect(isInside(join(root, 'sub'), [`${root}/`])).toBe(true);
    expect(isInside(`${root}-other`, [`${root}/`])).toBe(false);
  });
});

describe('isRoundId', () => {
  test('accepts lowercase letters, digits, _ and -', () => {
    for (const id of ['r-seed', 'nature_3', 'a', '9x'])
      expect(isRoundId(id)).toBe(true);
  });

  test('refuses paths, upper case, empty and over-long ids', () => {
    for (const id of [
      '',
      '../x',
      'a/b',
      'R-seed',
      '-lead',
      'a.json',
      'a b',
      'x'.repeat(65),
    ])
      expect(isRoundId(id)).toBe(false);
  });
});

describe('local checks', () => {
  test('isLocalUrl accepts only loopback http(s)', () => {
    expect(isLocalUrl('http://127.0.0.1:3160/lab')).toBe(true);
    expect(isLocalUrl('http://localhost:5173/')).toBe(true);
    expect(isLocalUrl('https://example.com/')).toBe(false);
    expect(isLocalUrl('file:///etc/passwd')).toBe(false);
    expect(isLocalUrl('http://127.0.0.1.example.com/')).toBe(false);
    expect(isLocalUrl('not a url')).toBe(false);
  });

  test('isLocalHost matches the port on loopback names only', () => {
    expect(isLocalHost('127.0.0.1:3170', 3170)).toBe(true);
    expect(isLocalHost('localhost:3170', 3170)).toBe(true);
    expect(isLocalHost('evil.example:3170', 3170)).toBe(false);
    expect(isLocalHost('127.0.0.1:3171', 3170)).toBe(false);
    expect(isLocalHost(null, 3170)).toBe(false);
  });
});

describe('byteRange', () => {
  test('no header, another unit, several or malformed ranges: the whole file', () => {
    for (const header of [
      null,
      '',
      'items=0-1',
      'bytes=0-1,4-5',
      'bytes=-',
      'bytes=5-2',
      'bytes=a-b',
      'bytes=1.5-3',
    ])
      expect(byteRange(header, 100)).toBeUndefined();
  });

  test('an open, a closed and a suffix range, clamped to the file', () => {
    expect(byteRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(byteRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(byteRange('Bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(byteRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-30', 100)).toEqual({ start: 70, end: 99 });
    expect(byteRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
    expect(byteRange('bytes=99-99', 100)).toEqual({ start: 99, end: 99 });
  });

  test('a range past the end is unsatisfiable', () => {
    expect(byteRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(byteRange('bytes=200-300', 100)).toBe('unsatisfiable');
    expect(byteRange('bytes=-0', 100)).toBe('unsatisfiable');
    expect(byteRange('bytes=0-', 0)).toBe('unsatisfiable');
    expect(byteRange('bytes=-5', 0)).toBe('unsatisfiable');
  });
});
