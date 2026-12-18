/**
 * The `copies` rule: a file kept as a copy of another stays equal to it.
 * `copies` in `harness.config.ts` lists the pairs, each
 * `{ source, copy, regions? }`:
 *
 * - `source` and `copy` are repo-relative paths, or globs in both: a glob
 *   pairs the files it matches by their path below its fixed part (the
 *   directories before the first segment with `*`, `?`, `[` or `{`), so
 *   `a/kit/**` and `b/kit/**` pair `a/kit/x.ts` with `b/kit/x.ts`. Only
 *   files git tracks or would track are matched.
 * - Without `regions` the copy is byte-identical to its source. With
 *   `regions: true`, lines from one containing `lf:own-begin` to the next
 *   containing `lf:own-end` are left out of both files before they are
 *   compared, so a copy may change a region its source marks, drop it, or
 *   add one of its own; everything outside regions stays identical. A
 *   region opened twice, closed without being opened, or left open is red.
 *
 * Red: a drifted copy (the finding names the first differing line of both
 * files), a missing source or copy, a copy with no source, and a source
 * glob that matches nothing. Pure code: it reads the files only.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { passed, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'copies';
const OWN_BEGIN = 'lf:own-begin';
const OWN_END = 'lf:own-end';
const GLOB_SEGMENT = /[*?[{]/;
/** Characters of a line a finding quotes. */
const SHOWN = 80;

export async function checkCopies(
  root: string,
  copies: readonly CopyPair[],
  files?: readonly string[],
): Promise<RuleResult> {
  if (copies.length === 0) return passed(RULE);
  const listed = files ?? (await repoFiles(root));
  const findings = await Promise.all(
    copies.map(async (pair) => checkPair(root, pair, listed)),
  );
  return { rule: RULE, findings: findings.flat(), notices: [] };
}

async function checkPair(
  root: string,
  pair: CopyPair,
  files: readonly string[],
): Promise<Finding[]> {
  const { pairs, findings } = pairFiles(pair, files);
  const drift = await Promise.all(
    pairs.map(async ([source, copy]) =>
      compareCopy(
        source,
        await readFile(join(root, source)),
        copy,
        await readFile(join(root, copy)),
        pair.regions,
      ),
    ),
  );
  return [...findings, ...drift.flat()];
}

/** The source and copy files of a pair, and a finding for each file missing on one side. */
function pairFiles(
  pair: CopyPair,
  files: readonly string[],
): { pairs: [string, string][]; findings: Finding[] } {
  if (!isGlob(pair.source)) {
    const present = new Set(files);
    const findings = [pair.source, pair.copy]
      .filter((path) => !present.has(path))
      .map((path) => ({
        file: path,
        message: `${path} is missing: copies pairs ${pair.source} with ${pair.copy}`,
      }));
    return {
      pairs: findings.length === 0 ? [[pair.source, pair.copy]] : [],
      findings,
    };
  }
  const sources = matching(pair.source, files);
  const copies = matching(pair.copy, files);
  const copyBase = fixedPart(pair.copy);
  const sourceBase = fixedPart(pair.source);
  if (sources.size === 0)
    return {
      pairs: [],
      findings: [
        { message: `copies: the source ${pair.source} matches no file` },
      ],
    };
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
 * the first differing line otherwise, or one per unbalanced region marker.
 */
export function compareCopy(
  sourcePath: string,
  source: Uint8Array,
  copyPath: string,
  copy: Uint8Array,
  regions: boolean,
): Finding[] {
  if (Buffer.from(source).equals(copy)) return [];
  const sourceLines = numbered(new TextDecoder().decode(source));
  const copyLines = numbered(new TextDecoder().decode(copy));
  if (!regions) return difference(sourcePath, sourceLines, copyPath, copyLines);
  const sourceKept = outsideRegions(sourceLines);
  const copyKept = outsideRegions(copyLines);
  const errors = [
    ...sourceKept.errors.map((error) => ({ file: sourcePath, ...error })),
    ...copyKept.errors.map((error) => ({ file: copyPath, ...error })),
  ];
  if (errors.length > 0) return errors;
  return difference(sourcePath, sourceKept.lines, copyPath, copyKept.lines, {
    marked: true,
  });
}

function numbered(text: string): Line[] {
  return text
    .split('\n')
    .map((line, index) => ({ number: index + 1, text: line }));
}

/** The lines outside `lf:own-begin` … `lf:own-end`, markers left out too. */
function outsideRegions(lines: readonly Line[]): {
  lines: Line[];
  errors: { line: number; message: string }[];
} {
  const kept: Line[] = [];
  const errors: { line: number; message: string }[] = [];
  let open: number | undefined;
  for (const line of lines) {
    if (line.text.includes(OWN_BEGIN)) {
      if (open !== undefined)
        errors.push({
          line: line.number,
          message: `${OWN_BEGIN} inside the region opened at line ${open}; close it with ${OWN_END} first`,
        });
      open = line.number;
    } else if (line.text.includes(OWN_END)) {
      if (open === undefined)
        errors.push({
          line: line.number,
          message: `${OWN_END} without an ${OWN_BEGIN} before it`,
        });
      open = undefined;
    } else if (open === undefined) kept.push(line);
  }
  if (open !== undefined)
    errors.push({
      line: open,
      message: `the region opened here with ${OWN_BEGIN} has no ${OWN_END}`,
    });
  return { lines: kept, errors };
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
    if (from?.text === to?.text) continue;
    const outside = marked ? ' outside the lf:own regions' : '';
    return [
      {
        file: copyPath,
        ...(to === undefined ? {} : { line: to.number }),
        message: `drifted from its source ${sourcePath}${outside}; first difference: source ${shown(from)}, copy ${shown(to)}. Copy the source over it${marked ? '' : ', or declare the pair with regions and mark the copy’s own lines'}`,
      },
    ];
  }
  if (marked) return [];
  return [
    {
      file: copyPath,
      message: `drifted from its source ${sourcePath} in bytes no line shows (not UTF-8 text); copy the source over it`,
    },
  ];
}

function shown(line: Line | undefined): string {
  if (line === undefined) return 'at its end';
  const text =
    line.text.length > SHOWN ? `${line.text.slice(0, SHOWN)}…` : line.text;
  return `line ${line.number} ${JSON.stringify(text)}`;
}

/** One entry of `copies` in `harness.config.ts`. */
export interface CopyPair {
  readonly source: string;
  readonly copy: string;
  /** Lines between `lf:own-begin` and `lf:own-end` may differ. */
  readonly regions: boolean;
}

interface Line {
  readonly number: number;
  readonly text: string;
}
