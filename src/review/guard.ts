/**
 * What the review app lets through: round ids, images and clips inside the
 * allowed roots and local page URLs. Everything else is refused.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';

const ROUND_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const VIDEO_TYPES: Readonly<Record<string, string>> = {
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ...IMAGE_TYPES,
  ...VIDEO_TYPES,
};

/** A round id: lowercase letters, digits, `_` and `-`, at most 64 characters. */
export function isRoundId(id: string): boolean {
  return ROUND_ID.test(id);
}

/** Whether `file` names a clip the page can play (.webm, .mp4). */
export function isVideoFile(file: string): boolean {
  return VIDEO_TYPES[path.extname(file).toLowerCase()] !== undefined;
}

/**
 * The image or clip at the absolute path `requested` when it, after
 * resolving symbolic links and `..`, is a file inside one of `roots` (real
 * paths) and both names carry an image or clip extension; otherwise undefined.
 */
export function mediaInside(
  requested: string,
  roots: readonly string[],
): MediaHit | undefined {
  if (!path.isAbsolute(requested) || mediaType(requested) === undefined)
    return undefined;
  let real: string;
  try {
    real = realpathSync(requested);
  } catch {
    // Missing, a broken link or a name with a NUL byte: refused alike.
    return undefined;
  }
  const type = mediaType(real);
  if (type === undefined || !isInside(real, roots)) return undefined;
  return { file: real, type };
}

/** Whether the real path `real` is or lies inside one of the real directories `roots`. */
export function isInside(real: string, roots: readonly string[]): boolean {
  return roots.some(
    (root) =>
      real === root ||
      real.startsWith(root.endsWith(path.sep) ? root : root + path.sep),
  );
}

function mediaType(file: string): string | undefined {
  return MEDIA_TYPES[path.extname(file).toLowerCase()];
}

export interface MediaHit {
  file: string;
  type: string;
}

const RANGE = /^bytes=(\d*)-(\d*)$/i;

/**
 * The single byte range a `Range` header asks of a file of `size` bytes:
 * undefined for no header, another unit, several ranges or a malformed one
 * (the whole file is served then), `'unsatisfiable'` when it starts past the
 * end (416), otherwise the range clamped to the file.
 */
export function byteRange(
  header: string | null,
  size: number,
): ByteRange | 'unsatisfiable' | undefined {
  const match = header === null ? null : RANGE.exec(header.trim());
  if (match === null) return undefined;
  const [, first = '', last = ''] = match;
  if (first === '') {
    // A suffix: the last n bytes.
    if (last === '') return undefined;
    const length = Number(last);
    if (length === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? Infinity : Number(last);
  if (end < start) return undefined;
  if (start >= size) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

/** Inclusive byte range of a file, as in `Content-Range`. */
export interface ByteRange {
  start: number;
  end: number;
}

/** An http(s) URL on this machine (127.0.0.1, localhost or [::1]). */
export function isLocalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Whether a request's Host header names this server on a loopback name, so a
 * page on another site that rebinds its DNS to 127.0.0.1 cannot read it.
 */
export function isLocalHost(host: string | null, port: number): boolean {
  return (
    host !== null &&
    [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`].includes(host)
  );
}
