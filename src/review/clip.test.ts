import { afterAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clip,
  durationOf,
  encodeArgs,
  findFfmpeg,
  newestFfmpegDir,
  parseClipArgs,
} from './clip.ts';

describe('parseClipArgs', () => {
  test('defaults: from 0, 8 s, 25 fps, no scaling', () => {
    expect(parseClipArgs(['rec.webm', 'out/intro-A-side.webm'])).toEqual({
      input: 'rec.webm',
      output: 'out/intro-A-side.webm',
      from: 0,
      seconds: 8,
      fps: 25,
    });
  });

  test('reads --from, --seconds, --width and --fps', () => {
    expect(
      parseClipArgs([
        'frames',
        'o.WEBM',
        '--from',
        '1.5',
        '--seconds',
        '10',
        '--width',
        '960',
        '--fps',
        '12',
      ]),
    ).toEqual({
      input: 'frames',
      output: 'o.WEBM',
      from: 1.5,
      seconds: 10,
      width: 960,
      fps: 12,
    });
  });

  test('refuses an mp4, a length outside 5–10 s and bad numbers', () => {
    for (const argv of [
      ['in.webm'],
      ['in.webm', 'out.mp4'],
      ['in.webm', 'out.webm', 'extra'],
      ['in.webm', 'out.webm', '--seconds', '4'],
      ['in.webm', 'out.webm', '--seconds', '11'],
      ['in.webm', 'out.webm', '--width', '12.5'],
      ['in.webm', 'out.webm', '--fps', '0'],
      ['in.webm', 'out.webm', '--from', '-1'],
      ['in.webm', 'out.webm', '--from'],
      ['in.webm', 'out.webm', '--speed', '2'],
    ])
      expect(typeof parseClipArgs(argv)).toBe('string');
  });
});

describe('ffmpeg', () => {
  test('the newest Playwright ffmpeg revision wins', () => {
    expect(
      newestFfmpegDir([
        'chromium-1234',
        'ffmpeg-1011',
        'ffmpeg-1013',
        'ffmpeg-x',
      ]),
    ).toBe('ffmpeg-1013');
    expect(newestFfmpegDir(['chromium-1234'])).toBeUndefined();
  });

  test('LOOPFACTORY_FFMPEG overrides the search', () => {
    expect(findFfmpeg({ LOOPFACTORY_FFMPEG: '/opt/ffmpeg' })).toBe(
      '/opt/ffmpeg',
    );
    expect(
      findFfmpeg({ PLAYWRIGHT_BROWSERS_PATH: '/nowhere/at/all' }),
    ).toBeUndefined();
  });

  test('a recording is trimmed, scaled and encoded without sound', () => {
    const args = encodeArgs(
      {
        input: 'rec.webm',
        output: 'o.webm',
        from: 2,
        seconds: 6,
        width: 640,
        fps: 25,
      },
      'libvpx-vp9',
      false,
    );
    expect(args.join(' ')).toContain('-i rec.webm -ss 2 -t 6 -an');
    expect(args.join(' ')).toContain('-vf scale=640:-2');
    expect(args.join(' ')).toContain('-c:v libvpx-vp9');
    expect(args.at(-1)).toBe('o.webm');
  });

  test('frames come from stdin as JPEG at the frame rate', () => {
    const args = encodeArgs(
      { input: 'frames', output: 'o.webm', from: 0, seconds: 8, fps: 12 },
      'libvpx',
      true,
    );
    expect(args.join(' ')).toContain(
      '-f image2pipe -framerate 12 -c:v mjpeg -i pipe:0',
    );
    expect(args).not.toContain('-vf');
  });

  test('durationOf reads the Duration line', () => {
    expect(durationOf('  Duration: 00:01:06.40, start: 0.0')).toBeCloseTo(66.4);
    expect(durationOf('no duration')).toBeUndefined();
  });
});

// A 16×16 JPEG; Playwright's ffmpeg decodes JPEG frames but no PNG.
const FRAME = Buffer.from(
  '/9j/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwATExMTExMgExMgLSAgIC09LS0tLT1NPT09PT1NXU1NTU1NTV1dXV1dXV1dcHBwcHBwg4ODg4OTk5OTk5OTk5OT/9sAQwEXGBglIyVAIyNAmWhVaJmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZ/90ABAAB/9oADAMBAAIRAxEAPwDmo3Mbbl9CPz4plFFAXP/Z',
  'base64',
);
describe('clip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lf-test-review-clip-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('a frame folder becomes a clip and a poster, or it names the missing ffmpeg', async () => {
    const frames = join(dir, 'frames');
    mkdirSync(frames);
    for (let i = 0; i < 10; i++)
      writeFileSync(join(frames, `${String(i).padStart(4, '0')}.jpg`), FRAME);
    const out = join(dir, 'intro-A-side.webm');
    const lines: string[] = [];
    const errors: string[] = [];
    const code = await clip(
      [frames, out, '--fps', '2', '--seconds', '5'],
      process.env,
      { log: (line) => lines.push(line), error: (line) => errors.push(line) },
    );
    if (findFfmpeg(process.env) === undefined) {
      expect(code).toBe(2);
      expect(errors.join('\n')).toContain('no ffmpeg');
      return;
    }
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('(5.0 s,');
    expect(existsSync(out)).toBe(true);
    expect(existsSync(join(dir, 'intro-A-side.png'))).toBe(true);
  });

  test('a missing input is a usage error', async () => {
    const errors: string[] = [];
    const code = await clip(
      [join(dir, 'nothing'), join(dir, 'out.webm')],
      { LOOPFACTORY_FFMPEG: '/bin/false' },
      { log: () => undefined, error: (line) => errors.push(line) },
    );
    expect(code).toBe(2);
    expect(errors.join('\n')).toContain('no such recording');
  });
});
