/**
 * Make the short clip of a review-round option with the ffmpeg that Playwright
 * already ships, so nothing is installed:
 *
 *   loopfactory review clip <in> <out.webm> [--from <s>] [--seconds <5–10>]
 *                           [--width <px>] [--fps <n>]
 *
 * <in> is a Playwright recording (a `.webm`) or a folder of JPEG frames
 * (screenshots named `0001.jpg`, `0002.jpg`, …), played in name
 * order at --fps (default 25). The clip starts --from seconds in (default 0),
 * lasts --seconds (default 8), is scaled to --width pixels when given and has
 * no sound. Next to it goes `<out>.png`, its first frame, which `new-round`
 * takes as the poster. The page loops the clip.
 *
 * Playwright's ffmpeg is a minimal build: it reads WebM and JPEG frames and
 * writes WebM (VP9, VP8 in older builds) and PNG only. Point LOOPFACTORY_FFMPEG
 * at another ffmpeg to use that one.
 */
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Io } from '../check.ts';
import { withoutToken } from '../check/shared.ts';

const USAGE =
  'usage: loopfactory review clip <recording.webm | jpeg-frame-dir> <out.webm> [--from <s>] [--seconds <5–10>] [--width <px>] [--fps <n>]';
const FRAME = /\.jpe?g$/i;
const MIN_SECONDS = 5;
const FLAGS = new Set(['--from', '--seconds', '--width', '--fps']);

/**
 * Makes the clip and its poster; 0 done, 1 ffmpeg failed, 2 usage error or
 * no ffmpeg.
 */
export async function clip(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: Io,
): Promise<number> {
  const parsed = parseClipArgs(argv);
  if (typeof parsed === 'string') return failed(io, parsed, 2);
  // Absolute paths: a name starting with `-` must not read as an ffmpeg option.
  const args = {
    ...parsed,
    input: path.resolve(parsed.input),
    output: path.resolve(parsed.output),
  };
  const ffmpeg = findFfmpeg(env);
  if (ffmpeg === undefined)
    return failed(
      io,
      "no ffmpeg: install Playwright's browsers (they bring ffmpeg) or set LOOPFACTORY_FFMPEG",
      2,
    );
  let folder: boolean;
  try {
    folder = statSync(args.input).isDirectory();
  } catch {
    return failed(io, `no such recording or frame folder: ${args.input}`, 2);
  }
  let frames: Blob | undefined;
  if (folder) {
    const stream = await frameStream(args.input);
    if (typeof stream === 'string') return failed(io, stream, 2);
    frames = stream;
  }
  // Playwright's newer builds encode VP9, older ones VP8.
  const encoders = Bun.spawnSync([ffmpeg, '-hide_banner', '-encoders'], {
    env: withoutToken(process.env),
  });
  const codec = encoders.stdout.toString().includes('libvpx-vp9')
    ? 'libvpx-vp9'
    : 'libvpx';
  mkdirSync(path.dirname(args.output), { recursive: true });
  const encoded = run(
    ffmpeg,
    encodeArgs(args, codec, frames !== undefined),
    frames,
  );
  if (!encoded.ok) return failed(io, encoded.log.trim(), 1);
  const poster = args.output.replace(/\.webm$/i, '.png');
  const still = run(ffmpeg, [
    '-y',
    '-hide_banner',
    '-i',
    args.output,
    '-frames:v',
    '1',
    '-update',
    '1',
    poster,
  ]);
  if (!still.ok) return failed(io, still.log.trim(), 1);
  const seconds = durationOf(still.log);
  io.log(
    `${args.output} (${seconds === undefined ? '?' : seconds.toFixed(1)} s, ${codec})\n${poster} (poster)`,
  );
  if (seconds !== undefined && seconds < MIN_SECONDS)
    io.error(
      'shorter than 5 s: record longer, add frames or start earlier with --from',
    );
  return 0;
}

/** The clip arguments in `argv`, or a message saying what is wrong. */
export function parseClipArgs(argv: readonly string[]): ClipArgs | string {
  const positional: string[] = [];
  const flags = new Map<string, number>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    if (!FLAGS.has(arg)) return `unknown option ${arg}\n${USAGE}`;
    const value = Number(argv[++i]);
    if (!Number.isFinite(value) || value < 0)
      return `${arg} needs a non-negative number\n${USAGE}`;
    flags.set(arg, value);
  }
  const [input, output] = positional;
  if (input === undefined || output === undefined || positional.length > 2)
    return USAGE;
  if (!output.toLowerCase().endsWith('.webm'))
    return `the clip must be a .webm (Playwright's ffmpeg writes no mp4): ${output}`;
  const seconds = flags.get('--seconds') ?? 8;
  if (seconds < 5 || seconds > 10)
    return `--seconds must lie between 5 and 10, got ${String(seconds)}`;
  const width = flags.get('--width');
  if (width !== undefined && (!Number.isInteger(width) || width < 2))
    return `--width must be a whole number of pixels, got ${String(width)}`;
  const fps = flags.get('--fps') ?? 25;
  if (fps <= 0) return '--fps must be above 0';
  return {
    input,
    output,
    from: flags.get('--from') ?? 0,
    seconds,
    ...(width === undefined ? {} : { width }),
    fps,
  };
}

/** The ffmpeg to run: LOOPFACTORY_FFMPEG, else the newest one Playwright installed. */
export function findFfmpeg(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const own = env.LOOPFACTORY_FFMPEG;
  if (own !== undefined && own !== '') return own;
  const cache =
    env.PLAYWRIGHT_BROWSERS_PATH ??
    (process.platform === 'darwin'
      ? path.join(homedir(), 'Library', 'Caches', 'ms-playwright')
      : path.join(homedir(), '.cache', 'ms-playwright'));
  let names: string[];
  try {
    names = readdirSync(cache);
  } catch {
    return undefined;
  }
  const dir = newestFfmpegDir(names);
  if (dir === undefined) return undefined;
  const binary = path.join(
    cache,
    dir,
    process.platform === 'darwin' ? 'ffmpeg-mac' : 'ffmpeg-linux',
  );
  return existsSync(binary) ? binary : undefined;
}

/** The newest `ffmpeg-<revision>` folder name in `names`, or undefined. */
export function newestFfmpegDir(names: readonly string[]): string | undefined {
  let best: { name: string; revision: number } | undefined;
  for (const name of names) {
    const match = /^ffmpeg-(\d+)$/.exec(name);
    if (match === null) continue;
    const revision = Number(match[1]);
    if (best === undefined || revision > best.revision)
      best = { name, revision };
  }
  return best?.name;
}

/**
 * The ffmpeg arguments that encode `args` with the encoder `codec`; the input
 * is read from stdin as JPEG frames when `frames` is set.
 */
export function encodeArgs(
  args: ClipArgs,
  codec: string,
  frames: boolean,
): string[] {
  const input = frames
    ? [
        '-f',
        'image2pipe',
        '-framerate',
        String(args.fps),
        '-c:v',
        'mjpeg',
        '-i',
        'pipe:0',
      ]
    : ['-i', args.input];
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    ...input,
    '-ss',
    String(args.from),
    '-t',
    String(args.seconds),
    '-an',
    ...(args.width === undefined
      ? []
      : ['-vf', `scale=${String(args.width)}:-2`]),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    codec,
    '-b:v',
    '2M',
    '-deadline',
    'good',
    '-cpu-used',
    '4',
    args.output,
  ];
}

export interface ClipArgs {
  input: string;
  output: string;
  from: number;
  seconds: number;
  width?: number;
  fps: number;
}

/** The duration ffmpeg reports in `log` (`Duration: 00:00:06.40`), in seconds. */
export function durationOf(log: string): number | undefined {
  const match = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
  if (match === null) return undefined;
  const [, h = '0', m = '0', s = '0'] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

function failed(io: Io, message: string, code: number): number {
  io.error(`review clip: ${message}`);
  return code;
}

function run(
  ffmpeg: string,
  args: string[],
  stdin?: Blob,
): { ok: boolean; log: string } {
  const proc = Bun.spawnSync([ffmpeg, ...args], {
    env: withoutToken(process.env),
    stdin: stdin ?? 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { ok: proc.exitCode === 0, log: proc.stderr.toString() };
}

/** The JPEG frames of `dir` in name order as one stream, or a message. */
async function frameStream(dir: string): Promise<Blob | string> {
  const names = readdirSync(dir).sort();
  const frames = names.filter((name) => FRAME.test(name));
  if (frames.length === 0)
    return names.some((name) => /\.png$/i.test(name))
      ? `${dir} holds PNG frames, which Playwright's ffmpeg cannot read; take them as JPEG (0001.jpg, 0002.jpg, …)`
      : `${dir} holds no .jpg frames`;
  const parts = await Promise.all(
    frames.map((name) => Bun.file(path.join(dir, name)).arrayBuffer()),
  );
  return new Blob(parts);
}
