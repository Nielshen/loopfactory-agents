/**
 * Where the review app keeps its rounds and answers and which directories it
 * may serve images and clips from, read from the `review` section of
 * `harness.config.ts` in the main checkout:
 *
 *   review: {
 *     port: 3170,                  // on 127.0.0.1
 *     root: 'tmp/review',          // rounds/, answers.jsonl; relative to the main checkout
 *     mediaRoots: ['/abs/dir'],    // extra media roots, absolute
 *   }
 *
 * The main checkout, not the worktree a command starts from, so one server
 * serves every worktree; a worktree's own `tmp/` is reached through
 * `mediaRoots`, the main checkout's `tmp/` always is.
 */
import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '../check/shared.ts';
import { configSection } from '../harness-config.ts';
import { mainCheckout } from '../worktree.ts';
import type { Env } from '../worktree.ts';

export const DEFAULT_PORT = 3170;
const DEFAULT_ROOT = 'tmp/review';
const MAX_PORT = 65_535;

/** The config of the repo at `cwd`, read from its main checkout; creates the root's folders. */
export async function loadReviewConfig(
  cwd: string,
  env: Env,
): Promise<ReviewConfig> {
  const base = await mainCheckout(cwd, env);
  if (base === undefined)
    throw new Error(`review: ${cwd} is not in a git repo`);
  return reviewConfig(
    parseReviewSection(await configSection(base, 'review')),
    base,
  );
}

/** The `review` section, checked; undefined gives the defaults. */
export function parseReviewSection(value: unknown): ReviewSection {
  if (value === undefined) return {};
  if (!isRecord(value))
    throw new Error('harness.config.ts: review must be an object');
  const { port, root, mediaRoots } = value;
  if (
    port !== undefined &&
    (typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port > MAX_PORT)
  )
    throw new Error('harness.config.ts: review.port must be a port number');
  if (root !== undefined && (typeof root !== 'string' || root === ''))
    throw new Error('harness.config.ts: review.root must be a folder');
  if (mediaRoots !== undefined && !isAbsoluteList(mediaRoots))
    throw new Error(
      'harness.config.ts: review.mediaRoots must be a list of absolute folders',
    );
  return {
    ...(port === undefined ? {} : { port }),
    ...(root === undefined ? {} : { root }),
    ...(mediaRoots === undefined ? {} : { mediaRoots }),
  };
}

/**
 * The configuration for `section` below the checkout `base`, creating the
 * root's `rounds/`. Media roots that do not exist are left out: a missing
 * root cannot hold a file. A filesystem root is refused.
 */
export function reviewConfig(
  section: ReviewSection,
  base: string,
): ReviewConfig {
  const wanted = checkedRoot(reviewRoot(section, base));
  mkdirSync(path.join(wanted, 'rounds'), { recursive: true });
  const root = checkedRoot(realpathSync(wanted));
  const imageRoots: string[] = [];
  for (const dir of [
    root,
    path.join(base, 'tmp'),
    ...(section.mediaRoots ?? []),
  ]) {
    const real = realDir(dir);
    if (real !== undefined && !imageRoots.includes(real))
      imageRoots.push(checkedRoot(real));
  }
  return {
    port: section.port ?? DEFAULT_PORT,
    root,
    roundsDir: path.join(root, 'rounds'),
    answersFile: path.join(root, 'answers.jsonl'),
    imageRoots,
  };
}

/** The review root below `base`, unresolved and not created. */
export function reviewRoot(section: ReviewSection, base: string): string {
  return path.resolve(base, section.root ?? DEFAULT_ROOT);
}

/** `dir` resolved through symbolic links, or undefined when it does not exist. */
export function realDir(dir: string): string | undefined {
  try {
    return realpathSync(dir);
  } catch {
    return undefined;
  }
}

function isAbsoluteList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((dir) => typeof dir === 'string' && path.isAbsolute(dir))
  );
}

/** Refuses a filesystem root (`/`): it would serve every file. */
function checkedRoot(dir: string): string {
  if (path.parse(dir).root === dir)
    throw new Error(
      `review: ${dir} is a filesystem root; name a folder below it in review.root or review.mediaRoots`,
    );
  return dir;
}

export interface ReviewSection {
  readonly port?: number;
  readonly root?: string;
  readonly mediaRoots?: readonly string[];
}

export interface ReviewConfig {
  readonly port: number;
  /** Real path of the review root. */
  readonly root: string;
  readonly roundsDir: string;
  readonly answersFile: string;
  /** Real paths of the directories images and clips may be served from. */
  readonly imageRoots: readonly string[];
}
