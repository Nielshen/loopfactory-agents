/**
 * The `copies` rule: a file kept as a copy of another stays equal to it.
 * `copies` in `harness.config.ts` lists the pairs, each
 * `{ source, copy, regions? }`:
 *
 * - `source` and `copy` are repo-relative paths, or globs in both: a glob
 *   pairs the files it matches by their path below its fixed part (the
 *   directories before the first segment with `*`, `?`, `[` or `{`), so
 *   `a/kit/**` and `b/kit/**` pair `a/kit/x.ts` with `b/kit/x.ts`. A path
 *   with a literal `[` or `{` (`app/[id]/page.tsx`) is taken as a path when
 *   both sides exist as files. Only files git tracks or would track are
 *   matched, and only regular files: a symbolic link is red, never read.
 * - Without `regions` the copy is byte-identical to its source. With
 *   `regions: true`, the source marks the regions a copy owns: a line that
 *   is only a comment holding `lf:own-begin` opens one, a line that is only
 *   a comment holding `lf:own-end` closes it (`//`, `#`, `--`, `;`, `/* … *\/`
 *   or `<!-- … -->`). The lines between them may differ; everything else,
 *   the marker lines included, is compared byte for byte, so the copy has
 *   the same regions in the same places. A region opened twice, closed
 *   without being opened, or left open is red, and so is a source whose
 *   regions hold more than half of its lines, or all of its text: such a
 *   file is no copy.
 *
 * Red: a drifted copy (the finding names the first differing line of both
 * files), a missing source or copy, a copy with no source, a pair whose
 * sides are the same file, and a source glob that matches nothing. Pure
 * code: it reads the files only.
 */
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { passed, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'copies';
const GLOB_SEGMENT = /[*?[{]/;
/** A line that is only a comment holding a region marker. */
const MARKER =
  /^\s*(?:\/\/|#|--|;|<!--|\/\*)\s*lf:own-(begin|end)\s*(?:-->|\*\/)?\s*$/;
const NEWLINE = 0x0a;
/** Shows a line as it is: a byte-order mark stays, a bad byte shows as U+FFFD. */
const DECODER = new TextDecoder('utf-8', { ignoreBOM: true });
/** Characters of a line a finding quotes. */
const SHOWN = 80;

export async function checkCopies(
  root: string,
  copies: readonly CopyPair[],
  files?: readonly string[],
): Promise<RuleResult> {
  if (copies.length === 0) return passed(RULE);
  const listed = files ?? (await repoFiles(root));
  const present = new Set(listed);
  const findings = await Promise.all(
    copies.map(async (pair) => checkPair(root, pair, listed, present)),
  );
  return { rule: RULE, findings: findings.flat(), notices: [] };
}

async function checkPair(
  root: string,
  pair: CopyPair,
  files: readonly string[],
  present: ReadonlySet<string>,
): Promise<Finding[]> {
  const { pairs, findings } = pairFiles(pair, files, present);
  const drift = await Promise.all(
    pairs.map(async ([source, copy]) => {
      const links = await notRegular(root, [source, copy]);
      if (links.length > 0) return links;
      return compareCopy(
        source,
        await readFile(join(root, source)),
        copy,
        await readFile(join(root, copy)),
        pair.regions,
      );
    }),
  );
  return [...findings, ...drift.flat()];
}

/** A finding for each path that is not a regular file; a symbolic link is not followed. */
async function notRegular(
  root: string,
  paths: readonly string[],
): Promise<Finding[]> {
  const stats = await Promise.all(
    paths.map(async (path) => ({ path, stat: await lstat(join(root, path)) })),
  );
  return stats
    .filter(({ stat }) => !stat.isFile())
    .map(({ path, stat }) => ({
      file: path,
      message: `${path} is ${stat.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}: copies compares regular files only`,
    }));
}

/** The source and copy files of a pair, and a finding for each file missing on one side. */
function pairFiles(
  pair: CopyPair,
  files: readonly string[],
  present: ReadonlySet<string>,
): { pairs: [string, string][]; findings: Finding[] } {
  const literal = present.has(pair.source) && present.has(pair.copy);
  if (!isGlob(pair.source) || literal) {
    const findings = [pair.source, pair.copy]
      .filter((path) => !present.has(path))
      .map((path) => ({
        file: path,
        message: `${path} is missing: copies pairs ${pair.source} with ${pair.copy}`,
      }));
    if (findings.length > 0) return { pairs: [], findings };
    return pair.source === pair.copy
      ? { pairs: [], findings: [sameFile(pair, pair.source)] }
      : { pairs: [[pair.source, pair.copy]], findings: [] };
  }
  const sources = matching(pair.source, files);
  const copies = matching(pair.copy, files);
  if (sources.size === 0)
    return {
      pairs: [],
      findings: [
        { message: `copies: the source ${pair.source} matches no file` },
      ],
    };
  const sourcePaths = new Set(sources.values());
  const both = [...copies.values()].filter((copy) => sourcePaths.has(copy));
  if (both.length > 0)
    return { pairs: [], findings: both.map((file) => sameFile(pair, file)) };
  const copyBase = fixedPart(pair.copy);
  const sourceBase = fixedPart(pair.source);
  const pairs: [string, string][] = [];
  const findings: Finding[] = [];
  for (const [relative, source] of sources) {
    const copy = copies.get(relative);
    if (copy === undefined)
      findings.push({
        file: joined(copyBase, relative),
        message: `${joined(copyBase, relative)} is missing: it is the copy of ${source} (${pair.copy})`,
      });
    else pairs.push([source, copy]);
  }
  for (const [relative, copy] of copies)
    if (!sources.has(relative))
      findings.push({
        file: copy,
        message: `${copy} has no source: ${joined(sourceBase, relative)} does not exist (${pair.source}); delete the copy or add the source`,
      });
  return { pairs, findings };
}

function sameFile(pair: CopyPair, file: string): Finding {
  return {
    file,
    message: `${file} is matched by both the source ${pair.source} and the copy ${pair.copy}: a file cannot be its own copy`,
  };
}

/** The files a glob matches, by their path below its fixed part. */
function matching(
  pattern: string,
  files: readonly string[],
): Map<string, string> {
  const glob = new Bun.Glob(pattern);
  const base = fixedPart(pattern);
  const prefix = base === '' ? '' : `${base}/`;
  const found = new Map<string, string>();
  for (const file of files)
    if (file.startsWith(prefix) && glob.match(file))
      found.set(file.slice(prefix.length), file);
  return found;
}

/** The directories of a glob before its first segment with a glob character. */
function fixedPart(pattern: string): string {
  const segments = pattern.split('/');
  const first = segments.findIndex((segment) => isGlob(segment));
  return segments.slice(0, first).join('/');
}

/** True when the path has a glob segment. */
export function isGlob(path: string): boolean {
  return GLOB_SEGMENT.test(path);
}

function joined(base: string, relative: string): string {
  return base === '' ? relative : `${base}/${relative}`;
}

/**
 * The findings for one copy against its source: none when equal, one naming
 * the first differing line otherwise, or the region errors of either file.
 * Lines are compared as bytes, so a byte-order mark, a line ending or a
 * byte that is not UTF-8 counts like any other change.
 */
export function compareCopy(
  sourcePath: string,
  source: Uint8Array,
  copyPath: string,
  copy: Uint8Array,
  regions: boolean,
): Finding[] {
  if (Buffer.from(source).equals(copy)) return [];
  const sourceLines = lines(source);
  const copyLines = lines(copy);
  if (!regions) return difference(sourcePath, sourceLines, copyPath, copyLines);
  const sourceKept = outsideRegions(sourceLines);
  const copyKept = outsideRegions(copyLines);
  const errors = [
    ...sourceKept.errors.map((error) => ({ file: sourcePath, ...error })),
    ...copyKept.errors.map((error) => ({ file: copyPath, ...error })),
    ...coverage(sourcePath, sourceLines, sourceKept),
  ];
  if (errors.length > 0) return errors;
  return difference(sourcePath, sourceKept.lines, copyPath, copyKept.lines, {
    marked: true,
  });
}

/** The file split at each newline byte; each line keeps all its other bytes. */
function lines(bytes: Uint8Array): Line[] {
  const found: Line[] = [];
  let start = 0;
  for (let index = 0; index <= bytes.length; index += 1)
    if (index === bytes.length || bytes[index] === NEWLINE) {
      const raw = Buffer.from(bytes.subarray(start, index));
      found.push({ number: found.length + 1, raw, text: DECODER.decode(raw) });
      start = index + 1;
    }
  return found;
}

/**
 * The lines outside the regions, marker lines kept: only the lines between
 * an `lf:own-begin` and its `lf:own-end` are left out.
 */
function outsideRegions(all: readonly Line[]): Kept {
  const kept: Line[] = [];
  const errors: { line: number; message: string }[] = [];
  let open: number | undefined;
  let inside = 0;
  for (const line of all) {
    const marker = MARKER.exec(line.text)?.[1];
    if (marker === 'begin') {
      if (open !== undefined)
        errors.push({
          line: line.number,
          message: `lf:own-begin inside the region opened at line ${open}; close it with lf:own-end first`,
        });
      open = line.number;
      kept.push(line);
    } else if (marker === 'end') {
      if (open === undefined)
        errors.push({
          line: line.number,
          message: 'lf:own-end without an lf:own-begin before it',
        });
      open = undefined;
      kept.push(line);
    } else if (open === undefined) kept.push(line);
    else inside += 1;
  }
  if (open !== undefined)
    errors.push({
      line: open,
      message: 'the region opened here with lf:own-begin has no lf:own-end',
    });
  return { lines: kept, inside, errors };
}

/** A finding when the source's regions hold more than half its lines or all its text. */
function coverage(
  sourcePath: string,
  all: readonly Line[],
  kept: Kept,
): Finding[] {
  if (kept.inside === 0) return [];
  const text = kept.lines.some(
    (line) => line.text.trim() !== '' && !MARKER.test(line.text),
  );
  if (text && kept.inside * 2 <= all.length) return [];
  return [
    {
      file: sourcePath,
      message: `its lf:own regions hold ${kept.inside} of ${all.length} lines${text ? '' : ' and all of its text'}: a copy must share most of its source; shrink the regions or drop the pair`,
    },
  ];
}

function difference(
  sourcePath: string,
  source: readonly Line[],
  copyPath: string,
  copy: readonly Line[],
  { marked = false }: { marked?: boolean } = {},
): Finding[] {
  const length = Math.max(source.length, copy.length);
  for (let index = 0; index < length; index += 1) {
    const from = source[index];
    const to = copy[index];
    if (from !== undefined && to !== undefined && from.raw.equals(to.raw))
      continue;
    const outside = marked ? ' outside the lf:own regions' : '';
    return [
      {
        file: copyPath,
        ...(to === undefined ? {} : { line: to.number }),
        message: `drifted from its source ${sourcePath}${outside}; first difference: source ${shown(from)}, copy ${shown(to)}. Copy the source over it${marked ? '' : ', or declare the pair with regions and mark the copy’s own lines'}`,
      },
    ];
  }
  return [];
}

function shown(line: Line | undefined): string {
  if (line === undefined) return 'at its end';
  const text =
    line.text.length > SHOWN ? `${line.text.slice(0, SHOWN)}…` : line.text;
  const quoted = JSON.stringify(text)
    .replaceAll('\uFEFF', String.raw`\ufeff`)
    .replaceAll('\uFFFD', String.raw`\ufffd`);
  return `line ${line.number} ${quoted}`;
}

/** One entry of `copies` in `harness.config.ts`. */
export interface CopyPair {
  readonly source: string;
  readonly copy: string;
  /** Lines between `lf:own-begin` and `lf:own-end` may differ. */
  readonly regions: boolean;
}

interface Kept {
  readonly lines: readonly Line[];
  /** Lines inside regions, markers not counted. */
  readonly inside: number;
  readonly errors: readonly { line: number; message: string }[];
}

interface Line {
  readonly number: number;
  readonly raw: Buffer;
  readonly text: string;
}
