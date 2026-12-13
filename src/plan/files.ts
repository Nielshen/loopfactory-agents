/**
 * The `files` of a plan task (docs/plan/planning.md, section 8): repo paths,
 * folders or globs. Two entries overlap when one task's change could touch
 * the other's file; when unsure, they overlap, because a missed overlap lets
 * two parallel workers conflict.
 *
 * Paths are compared after `posix.normalize` (`./`, `//`, `x/..`) and case
 * folded (macOS file systems ignore case). A path without a trailing slash may
 * be a folder, so it overlaps everything below it. A glob (`*?[{`) overlaps a
 * path it matches; a glob overlaps another glob when the folders before
 * their first pattern hold one another; and a glob overlaps a path without a
 * file extension below that folder, which may be a folder it reaches into.
 */
import { posix } from 'node:path';

const GLOB = /[*?[{]/;
const EXTENSION = /\.[^./]+$/;

/** The normalized repo path, or undefined when it is absolute or leaves the repo. */
export function normalizeFile(file: string): string | undefined {
  if (file.startsWith('/')) return undefined;
  const normal = posix.normalize(file).replace(/\/+$/, '');
  if (normal === '.' || normal === '..' || normal.startsWith('../'))
    return undefined;
  return normal;
}

/** Whether two normalized entries of `files` may touch the same file. */
export function filesOverlap(first: string, second: string): boolean {
  const one = first.toLowerCase();
  const two = second.toLowerCase();
  const oneGlob = GLOB.test(one);
  const twoGlob = GLOB.test(two);
  if (!oneGlob && !twoGlob) return related(one, two);
  if (oneGlob && twoGlob) return related(fixedPart(one), fixedPart(two));
  const [glob, path] = oneGlob ? [one, two] : [two, one];
  if (new Bun.Glob(glob).match(path)) return true;
  const fixed = fixedPart(glob);
  if (fixed === path || below(fixed, path)) return true;
  return !EXTENSION.test(path) && below(path, fixed);
}

/** The folders of a glob before its first pattern segment; '' for the root. */
function fixedPart(glob: string): string {
  const segments = glob.split('/');
  const first = segments.findIndex((segment) => GLOB.test(segment));
  return segments.slice(0, first).join('/');
}

function related(one: string, two: string): boolean {
  return one === two || below(one, two) || below(two, one);
}

/** Whether `path` lies inside `folder`; everything lies inside the root ''. */
function below(path: string, folder: string): boolean {
  return folder === '' ? path !== '' : path.startsWith(`${folder}/`);
}
