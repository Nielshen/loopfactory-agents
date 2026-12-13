/**
 * GitHub closes every issue named after a closing keyword (`close`, `fix`,
 * `resolve` and their -s/-d forms) on merge, whatever the sentence around it
 * says: in code, after a negation ("does not close #6") or describing another
 * PR ("the PR that closes #7"). These helpers find such references and say
 * which ones close an issue the text does not mean to close.
 */
import {
  CLOSING_KEYWORD,
  fencedRanges,
  inRanges,
  partOfIssueNumbers,
} from './sections.ts';

// Words before the keyword, within its sentence, that a negation may sit in:
// "does not close", "will not by itself close", "doesn't actually fix".
const NEGATION_WINDOW = 4;
// Words before the keyword that `that` / `which` may sit in: "the PR that
// closes", "a PR which eventually fixes".
const PHRASE_WINDOW = 2;
// A line that starts a new block (list item, heading, quote, table row), so
// its sentence does not continue from the line above.
const BLOCK_START = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|>|\|)/;
const HEADING = /^\s*#{1,6}\s/;
// What may precede a keyword that starts its line: indentation, list markers
// and quote markers. Such a keyword starts a new sentence.
const LINE_LEAD = /^\s*(?:(?:[-*+]|\d+[.)]|>)\s*)*$/;
// Earlier lines a hard-wrapped sentence may continue from.
const MAX_WRAPPED_LINES = 2;

const READS: Record<Exclude<ClosingRef['kind'], 'plain'>, string> = {
  code: 'in code',
  negated: 'as a negation',
  phrase: 'as a description of another PR',
};

// Why the closing keywords in `texts` close an issue the PR does not mean to
// close; one problem per reference, identical ones once. `texts[0]` is the PR
// body, the rest its commit messages. `closes` says whether this PR may close
// issues: the top of its stack, or not in a stack. `Part of #N` counts only in
// the body: the closing PR of a stack carries the lower PRs' commits, which
// say `Part of #N` while its body says `Closes #N`.
export function closingKeywordProblems(
  texts: string[],
  opts: { closes: boolean },
): string[] {
  const partOf = new Set(partOfIssueNumbers(texts.slice(0, 1)));
  const problems = new Set<string>();
  for (const text of texts) {
    for (const { issue, keyword, line, kind } of closingRefs(text)) {
      const n = String(issue);
      const ref = `"${keyword} #${n}"`;
      if (kind !== 'plain') {
        problems.add(
          `${ref} on line ${String(line)} closes #${n} on merge although it reads ${READS[kind]}; write "the closing PR" or "Part of #${n}" instead`,
        );
      } else if (!opts.closes) {
        problems.add(
          `PR is below the top of its stack but says ${ref}: only the stack's last PR closes the issue; write "Part of #${n}"`,
        );
      } else if (partOf.has(issue)) {
        problems.add(
          `PR says both "Part of #${n}" and ${ref}: the keyword closes #${n} on merge; keep only one of them`,
        );
      }
    }
  }
  return [...problems];
}

export function closingRefs(text: string): ClosingRef[] {
  const fences = fencedRanges(text);
  const lines = text.split('\n');
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  const codeSpans = textCodeSpans(lines, lineStarts, fences);
  const refs: ClosingRef[] = [];
  for (const match of text.matchAll(CLOSING_KEYWORD)) {
    const keyword = match[1] ?? '';
    const index = match.index;
    let lineIndex = lineStarts.length - 1;
    while (lineIndex > 0 && (lineStarts[lineIndex] ?? 0) > index)
      lineIndex -= 1;
    const column = index - (lineStarts[lineIndex] ?? 0);
    const fenced = inRanges(index, fences);
    const inline = inRanges(index, codeSpans);
    const before = words(sentenceBefore(lines, lineIndex, column));
    const kind: ClosingRef['kind'] =
      fenced || inline
        ? 'code'
        : isNegated(before)
          ? 'negated'
          : isPhrase(before)
            ? 'phrase'
            : 'plain';
    refs.push({ issue: Number(match[2]), keyword, line: lineIndex + 1, kind });
  }
  return refs;
}

export interface ClosingRef {
  issue: number;
  keyword: string;
  // 1-based line of the keyword in its text.
  line: number;
  kind: 'code' | 'negated' | 'phrase' | 'plain';
}

// [start, end) offsets of inline code spans in `text`, outside fenced blocks.
// A span may wrap across the lines of one paragraph, so spans are read per
// paragraph: a run of lines that a blank line, a fence or a new block (list
// item, heading, quote, table row) ends, and that a heading line ends too.
function textCodeSpans(
  lines: string[],
  lineStarts: number[],
  fences: [number, number][],
): [number, number][] {
  const spans: [number, number][] = [];
  let from: number | undefined;
  let to = 0;
  const flush = (): void => {
    if (from === undefined) return;
    const start = lineStarts[from] ?? 0;
    const text = lines.slice(from, to + 1).join('\n');
    for (const [a, b] of inlineCodeSpans(text))
      spans.push([start + a, start + b]);
    from = undefined;
  };
  lines.forEach((line, index) => {
    const start = lineStarts[index] ?? 0;
    const fenced = inRanges(start, fences);
    if (fenced || line.trim() === '' || BLOCK_START.test(line)) flush();
    if (fenced || line.trim() === '') return;
    from ??= index;
    to = index;
    if (HEADING.test(line)) flush();
  });
  flush();
  return spans;
}

// [start, end) offsets of inline code spans in a run of text: a backtick run
// closes at the next run of the same length (CommonMark).
function inlineCodeSpans(text: string): [number, number][] {
  const runs = [...text.matchAll(/`+/g)];
  const spans: [number, number][] = [];
  let i = 0;
  while (i < runs.length) {
    const open = runs[i];
    const from = i;
    const closeAt =
      open === undefined
        ? -1
        : runs.findIndex(
            (run, k) => k > from && run[0].length === open[0].length,
          );
    const close = runs[closeAt];
    if (open === undefined || close === undefined) {
      i += 1;
      continue;
    }
    spans.push([open.index, close.index + close[0].length]);
    i = closeAt + 1;
  }
  return spans;
}

// The text of the keyword's sentence before it: back over at most a few
// hard-wrapped prose lines of the same paragraph, cut at the last sentence
// end. A keyword that starts its line starts a sentence, and no line that is a
// block of its own (list item, heading, quote, table row) is joined.
function sentenceBefore(
  lines: string[],
  lineIndex: number,
  column: number,
): string {
  let prefix = (lines[lineIndex] ?? '').slice(0, column);
  if (LINE_LEAD.test(prefix)) return prefix;
  let current = lineIndex;
  while (
    lineIndex - current < MAX_WRAPPED_LINES &&
    current > 0 &&
    !BLOCK_START.test(lines[current] ?? '')
  ) {
    const previous = lines[current - 1] ?? '';
    if (previous.trim() === '' || BLOCK_START.test(previous)) break;
    prefix = `${previous} ${prefix}`;
    current -= 1;
  }
  const ends = [...prefix.matchAll(/[.!?;](?=\s)/g)];
  const last = ends.at(-1);
  return last === undefined ? prefix : prefix.slice(last.index + 1);
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}'’]+/gu) ?? [];
}

function isNegated(before: string[]): boolean {
  const window = before.slice(-NEGATION_WINDOW);
  return window.some(
    (word, i) =>
      word === 'not' ||
      word === 'cannot' ||
      word === 'never' ||
      word === 'without' ||
      /n['’]t$/.test(word) ||
      (word === 'no' && window[i + 1] === 'longer'),
  );
}

// `that` / `which` shortly before, or `PR` / `pull request` right before the
// keyword unless it is "this PR" (the usual way to close an issue).
function isPhrase(before: string[]): boolean {
  if (
    before
      .slice(-PHRASE_WINDOW)
      .some((word) => word === 'that' || word === 'which')
  ) {
    return true;
  }
  const n = before.length;
  const last = before[n - 1];
  if (last === 'pr' || last === 'prs') return before[n - 2] !== 'this';
  if ((last === 'request' || last === 'requests') && before[n - 2] === 'pull') {
    return before[n - 3] !== 'this';
  }
  return false;
}
