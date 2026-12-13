/**
 * Marked sections of a pull request description. A section sits between
 * whole-line `<!-- <name>:start -->` and `<!-- <name>:end -->` markers, so
 * quoted or inline markers never match and several named sections live in
 * one body. Pure code; the `gh` calls are in `gh.ts`.
 */

const ANY_MARKER = /^<!-- .+:(?:start|end) -->\r?$/m;

/**
 * A GitHub closing keyword before `#N`: group 1 is the keyword, group 2 the
 * issue number. Only use it with `matchAll`, which copies the regex.
 */
export const CLOSING_KEYWORD =
  /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)/gi;

/** `content` between the markers of `name`; marker lines in it are refused. */
export function wrapSection(name: string, content: string): string {
  if (ANY_MARKER.test(content))
    throw new BodyError(
      'content must not contain <!-- <name>:start/end --> marker lines',
    );
  const { start, end } = markers(name);
  return `${start}\n${content.trim()}\n${end}`;
}

/** The trimmed text between the markers of `name`; undefined without them. */
export function readSection(body: string, name: string): string | undefined {
  const found = bounds(body, name);
  return found && body.slice(found.contentStart, found.contentEnd).trim();
}

/**
 * The body with the section `name` replaced by `block`; without the section,
 * `block` goes before the first match of `placement.before`, or at the end.
 */
export function upsertSection(
  body: string,
  name: string,
  block: string,
  placement: Placement = {},
): string {
  const section = block.trim();
  const found = bounds(body, name);
  if (found)
    return body.slice(0, found.start) + section + body.slice(found.end);
  if (placement.before) {
    const anchor = firstMatch(placement.before, body);
    if (anchor)
      return `${body.slice(0, anchor.index)}${section}\n\n${body.slice(anchor.index)}`;
  }
  const trimmed = body.trim();
  return trimmed.length > 0 ? `${trimmed}\n\n${section}` : section;
}

/**
 * The body without the section `name` and the blank lines after it; text the
 * section separated stays two paragraphs.
 */
export function removeSection(body: string, name: string): string {
  const found = bounds(body, name);
  if (!found) return body;
  const before = body.slice(0, found.start);
  const after = body.slice(found.end).replace(/^(?:\r?\n)+/, '');
  if (after.length === 0) return before.trimEnd();
  if (before.length === 0 || /\r?\n\r?\n$/.test(before)) return before + after;
  const eol = before.endsWith('\r\n') ? '\r\n' : '\n';
  return before.replace(/(?:\r?\n)?$/, eol + eol) + after;
}

/**
 * Lines that open a section, outside fenced code, in body order: `##`
 * headings and the start markers of generated sections.
 */
export function sectionStarts(body: string): RegExpExecArray[] {
  const fences = fencedRanges(body);
  return [...body.matchAll(/^(?:## .*|<!-- [\w-]+:start -->\r?)$/gm)].filter(
    (match) => !inRanges(match.index, fences),
  );
}

/**
 * Issue numbers a PR closes on merge: each `#N` needs its own closing keyword
 * (`Closes #7, #8` closes only #7); deduplicated and ascending.
 */
export function closingIssueNumbers(texts: readonly string[]): number[] {
  const numbers = new Set<number>();
  for (const text of texts)
    for (const match of text.matchAll(CLOSING_KEYWORD))
      numbers.add(Number(match[2]));
  return [...numbers].toSorted((a, b) => a - b);
}

/** Issue numbers a stacked PR works on without closing them (`Part of #N`). */
export function partOfIssueNumbers(texts: readonly string[]): number[] {
  const numbers = new Set<number>();
  for (const text of texts)
    for (const match of text.matchAll(/\bpart of #(\d+)/gi))
      numbers.add(Number(match[1]));
  return [...numbers].toSorted((a, b) => a - b);
}

/** The whole-line markers of `name`; undefined without a start marker. */
function bounds(body: string, name: string): Bounds | undefined {
  const { start, end } = markers(name);
  const fences = fencedRanges(body);
  const startLine = markerLines(body, start, fences)[0];
  const endLines = markerLines(body, end, fences);
  if (startLine === undefined) {
    if (endLines.length > 0) throw malformed(name);
    return undefined;
  }
  const endLine = endLines.find((line) => line > startLine);
  if (endLine === undefined) throw malformed(name);
  return {
    start: startLine,
    contentStart: startLine + start.length,
    contentEnd: endLine,
    end: endLine + end.length,
  };
}

function markers(name: string): { start: string; end: string } {
  return { start: `<!-- ${name}:start -->`, end: `<!-- ${name}:end -->` };
}

/**
 * `[start, end)` offsets of fenced code blocks (``` or ~~~); an unclosed
 * fence runs to the end of the body.
 */
export function fencedRanges(body: string): [number, number][] {
  const ranges: [number, number][] = [];
  let open: { index: number; fence: string } | undefined;
  for (const match of body.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*$/gm)) {
    const fence = match[1] ?? '';
    if (open === undefined) open = { index: match.index, fence };
    else if (
      fence.startsWith(open.fence.charAt(0)) &&
      fence.length >= open.fence.length &&
      /^ {0,3}[`~]+\s*$/.test(match[0])
    ) {
      ranges.push([open.index, match.index + match[0].length]);
      open = undefined;
    }
  }
  if (open) ranges.push([open.index, body.length]);
  return ranges;
}

/** Offsets of whole-line occurrences of `marker` outside fenced code. */
function markerLines(
  body: string,
  marker: string,
  fences: [number, number][],
): number[] {
  const line = new RegExp(`^${escapeRegExp(marker)}\\r?$`, 'gm');
  return [...body.matchAll(line)]
    .map((match) => match.index)
    .filter((index) => !inRanges(index, fences));
}

export function inRanges(
  index: number,
  ranges: readonly (readonly [number, number])[],
): boolean {
  return ranges.some(([from, to]) => index >= from && index < to);
}

function malformed(name: string): BodyError {
  return new BodyError(
    `malformed ${name} markers in the PR body; fix them by hand`,
  );
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function firstMatch(pattern: RegExp, body: string): RegExpExecArray | null {
  return new RegExp(pattern.source, pattern.flags.replaceAll(/[gy]/g, '')).exec(
    body,
  );
}

/**
 * A refusal about a PR body or the `gh` calls around it: printed as one line
 * by the verbs, unlike a programming error.
 */
export class BodyError extends Error {}

export interface Placement {
  readonly before?: RegExp;
}

interface Bounds {
  readonly start: number;
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly end: number;
}
