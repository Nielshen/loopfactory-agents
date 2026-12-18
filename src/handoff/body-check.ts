/**
 * Structure checks of a pull request description: the generated sections'
 * markers, the required headings with content under them and above the
 * handoff, the handoff section with its `Friction:` line (`none`, or a lesson
 * draft of what cost extra rounds) and GitHub's length limit. A write checks
 * only what it would break (`writeProblems`); `bodyProblems` checks a whole
 * body.
 */
import { closingKeywordProblems } from './closing-keywords.ts';
import { fencedRanges, inRanges, readSection } from './sections.ts';

/** GitHub's limit for a PR description, in characters. */
const BODY_LIMIT = 65_536;

/** A body longer than this gets a warning before it hits the limit. */
const BODY_WARN = 60_000;
const SHORTEN = 'shorten what is done to "as built"';

/**
 * The handoff's `Friction:` line, in any case: plain, quoted, as a list item,
 * or bold (`- **Friction:** none`); group 1 is its value.
 */
const FRICTION =
  /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__)?friction(?:\*\*|__)?[ \t]*:(?:\*\*|__)?(.*)$/i;
/** A `Friction` heading, whose value is the text under it. */
const FRICTION_HEADING = /^[ \t]*#{2,6}[ \t]+friction:?[ \t]*$/i;
const ANY_HEADING = /^[ \t]*#{1,6}[ \t]/;
const FRICTION_FILL =
  'a short lesson draft of what cost extra rounds (the same failure twice, a wrong or missing instruction, a failing tool, a hook denial, an owner correction) with an evidence link';

/** Without a `prBody` block in `harness.config.ts`. */
export const DEFAULT_BODY_RULES: BodyRules = {
  headings: ['Summary', 'Findings'],
  handoff: true,
};

/**
 * The PR-body rules of `check` for one body: markers, required sections,
 * the handoff, the length, and closing keywords (`closes`: the PR is the top
 * of its stack, or not in a stack).
 */
export function pullRequestBodyProblems(
  body: string,
  rules: BodyRules,
  closes: boolean,
): string[] {
  return [
    ...bodyProblems(body, rules),
    ...closingKeywordProblems([body], { closes }),
  ];
}

/** A new body: the required sections, empty, then the handoff markers around its heading. */
export function bodySkeleton(rules: BodyRules): string {
  return [
    ...rules.headings.flatMap((heading) => [`## ${heading}`, '']),
    ...(rules.handoff
      ? [
          '<!-- handoff:start -->',
          '## Handoff',
          '',
          'Friction: none',
          '<!-- handoff:end -->',
          '',
        ]
      : []),
  ].join('\n');
}

/** What is wrong with a whole body: markers, required sections, length. */
export function bodyProblems(body: string, rules: BodyRules): string[] {
  const problems = markerProblems(body);
  const lines = bodyLines(body);
  const handoffStart = lines.findIndex((line) => {
    const marker = markerOf(line);
    return marker?.name === 'handoff' && marker.kind === 'start';
  });
  for (const heading of rules.headings) {
    const content = headedContent(body, heading);
    if (content === undefined)
      problems.push(
        `the body has no "## ${heading}" (or "###") section, required by \`prBody.headings\` in harness.config.ts; \`loopfactory handoff --init <file>\` writes a skeleton`,
      );
    else if (content === '')
      problems.push(
        `the "${heading}" section is empty: fill it (write "None" when there is nothing)`,
      );
    else if (handoffStart !== -1 && headingIndex(lines, heading) > handoffStart)
      problems.push(
        `the "${heading}" section is below the handoff section: move it above <!-- handoff:start -->`,
      );
  }
  const handoff = handoffProblem(body, rules.handoff);
  if (handoff !== undefined) problems.push(handoff);
  if (body.length > BODY_LIMIT)
    problems.push(
      `the body is ${length(body.length)}, over GitHub's limit of ${length(BODY_LIMIT)}; ${SHORTEN}`,
    );
  return problems;
}

/** What writing `after` over `before` would break; empty when it is safe. */
export function writeProblems(before: string, after: string): string[] {
  const known = new Set(markerProblems(before));
  const problems = markerProblems(after).filter(
    (problem) => !known.has(problem),
  );
  const names = markerNames(after);
  for (const name of markerNames(before))
    if (!names.has(name)) problems.push(`the ${name} section would disappear`);
  const headings = counts(sectionHeadings(after));
  for (const [heading, count] of counts(sectionHeadings(before)))
    if ((headings.get(heading) ?? 0) < count)
      problems.push(`the heading "${heading}" would disappear`);
  if (after.length > BODY_LIMIT)
    problems.push(
      `the body would be ${length(after.length)}, over GitHub's limit of ${length(BODY_LIMIT)}; ${SHORTEN}`,
    );
  return problems;
}

/** Warnings about a body that still works: its length near the limit. */
export function bodyWarnings(body: string): string[] {
  return body.length > BODY_WARN
    ? [
        `the body is ${length(body.length)}, near GitHub's limit of ${length(BODY_LIMIT)}; ${SHORTEN}`,
      ]
    : [];
}

/** One message for each broken generated section, naming the section. */
export function markerProblems(body: string): string[] {
  const problems: string[] = [];
  const started = new Set<string>();
  const twice = new Set<string>();
  const open: string[] = [];
  for (const line of bodyLines(body)) {
    const marker = markerOf(line);
    if (marker === undefined) continue;
    const { name } = marker;
    if (marker.kind === 'end') {
      const at = open.lastIndexOf(name);
      if (at < 0)
        problems.push(`the ${name} section has an end marker without a start`);
      else open.splice(at, 1);
      continue;
    }
    if (started.has(name)) {
      if (!twice.has(name))
        problems.push(`the ${name} section is opened twice`);
      twice.add(name);
      if (open.includes(name)) continue;
    }
    started.add(name);
    const outer = open.at(-1);
    if (outer !== undefined)
      problems.push(`the ${name} section starts inside the ${outer} section`);
    open.push(name);
  }
  for (const name of open)
    problems.push(`the ${name} section has a start marker without an end`);
  return problems;
}

/**
 * The content under the first `##` or `###` heading named `heading`, up to
 * the next heading of the same or a higher level or a generated section;
 * undefined without the heading. Headings in fenced code or inside generated
 * sections do not count, nor do HTML comments.
 */
export function headedContent(
  body: string,
  heading: string,
): string | undefined {
  const lines = bodyLines(body);
  const start = headingIndex(lines, heading);
  if (start === -1) return undefined;
  const level = /^#+/.exec(lines[start]?.text ?? '')?.[0].length ?? 2;
  const rest = lines.slice(start + 1);
  const stop = rest.findIndex(
    (line) =>
      !line.ignored &&
      (new RegExp(`^#{2,${level}} `).test(line.text) ||
        markerOf(line)?.kind === 'start'),
  );
  return withoutComments(
    (stop === -1 ? rest : rest.slice(0, stop))
      .map((line) => line.text)
      .join('\n'),
  );
}

/** The line of the first `##` or `###` heading named `heading`; -1 without one. */
function headingIndex(lines: readonly BodyLine[], heading: string): number {
  const pattern = new RegExp(`^(#{2,3}) ${escapeRegExp(heading)}[ \\t]*$`);
  return lines.findIndex((line) => !line.ignored && pattern.test(line.text));
}

function handoffProblem(body: string, required: boolean): string | undefined {
  let section: string | undefined;
  try {
    section = readSection(body, 'handoff');
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (section === undefined)
    return required
      ? 'the body has no handoff section: write it with `loopfactory handoff --write <file>`'
      : undefined;
  if (handoffContent(section) === undefined)
    return 'the handoff section is empty: write it with `loopfactory handoff --write <file>`';
  const friction = frictionOf(section);
  if (friction === undefined)
    return `the handoff section has no "Friction:" line: write "Friction: none", or ${FRICTION_FILL}`;
  return friction === ''
    ? 'the "Friction:" line of the handoff is empty: write "none", or a short lesson draft of what cost extra rounds with an evidence link'
    : undefined;
}

/**
 * The value of the first `Friction:` line or `Friction` heading of a handoff
 * outside fenced code and HTML comments, without comments and bold marks;
 * undefined without one.
 */
export function frictionOf(section: string): string | undefined {
  const entry = frictionEntries(section)[0];
  if (entry === undefined) return undefined;
  return withoutComments(entry.value)
    .replaceAll(/^(?:\*\*|__)|(?:\*\*|__)$/g, '')
    .trim();
}

/**
 * The handoff text without its `## Handoff` heading; undefined when nothing
 * but HTML comments (a template placeholder), the `Friction:` line and
 * whitespace remain.
 */
export function handoffContent(
  section: string | undefined,
): string | undefined {
  if (section === undefined) return undefined;
  const text = section
    .trim()
    .replace(/^## Handoff[ \t]*(?:\r?\n|$)/, '')
    .trim();
  const rest = frictionEntries(text)
    .toReversed()
    .reduce(
      (kept, entry) =>
        kept.slice(0, entry.index) + kept.slice(entry.index + entry.length),
      text,
    );
  return withoutComments(rest) === '' ? undefined : text;
}

/**
 * The handoff's `Friction:` lines and `Friction` headings (each up to the
 * next heading) outside fenced code and HTML comments, with their offsets,
 * lengths and values.
 */
function frictionEntries(section: string): FrictionEntry[] {
  const skipped = [...fencedRanges(section), ...commentRanges(section)];
  const lines = [...section.matchAll(/^.*$/gm)].filter(
    (match) => !inRanges(match.index, skipped),
  );
  const entries: FrictionEntry[] = [];
  for (const [at, line] of lines.entries()) {
    const last = entries.at(-1);
    if (last !== undefined && line.index < last.index + last.length) continue;
    const value = FRICTION.exec(line[0])?.[1];
    if (value !== undefined) {
      entries.push({ index: line.index, length: line[0].length, value });
      continue;
    }
    if (!FRICTION_HEADING.test(line[0])) continue;
    const next = lines
      .slice(at + 1)
      .find((later) => ANY_HEADING.test(later[0]));
    const end = next?.index ?? section.length;
    entries.push({
      index: line.index,
      length: end - line.index,
      value: section.slice(line.index + line[0].length, end),
    });
  }
  return entries;
}

/** `[start, end)` offsets of HTML comments. */
export function commentRanges(text: string): [number, number][] {
  return [...text.matchAll(/<!--[\s\S]*?(?:-->|$(?![\s\S]))/g)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

/** The `##` and `###` headings outside fenced code and generated sections. */
function sectionHeadings(body: string): string[] {
  return bodyLines(body)
    .filter((line) => !line.ignored && /^#{2,3} /.test(line.text))
    .map((line) => line.text.trimEnd());
}

function markerNames(body: string): Set<string> {
  const names = new Set<string>();
  for (const line of bodyLines(body)) {
    const marker = markerOf(line);
    if (marker) names.add(marker.name);
  }
  return names;
}

/**
 * The body's lines; a line is ignored inside fenced code and between the
 * markers of a generated section (the marker lines themselves are not).
 */
function bodyLines(body: string): BodyLine[] {
  const fences = fencedRanges(body);
  const open = new Set<string>();
  return [...body.matchAll(/^.*$/gm)].map((match) => {
    const text = match[0].replace(/\r$/, '');
    const inFence = inRanges(match.index, fences);
    const marker = inFence ? undefined : parseMarker(text);
    if (marker?.kind === 'start') {
      const inside = open.size > 0;
      open.add(marker.name);
      return { text, inFence, ignored: inside };
    }
    if (marker !== undefined) open.delete(marker.name);
    return {
      text,
      inFence,
      ignored: inFence || (marker === undefined && open.size > 0),
    };
  });
}

function markerOf(line: BodyLine): Marker | undefined {
  return line.inFence ? undefined : parseMarker(line.text);
}

function parseMarker(text: string): Marker | undefined {
  const match = /^<!-- ([\w-]+):(start|end) -->$/.exec(text);
  if (match?.[1] === undefined) return undefined;
  return { name: match[1], kind: match[2] === 'start' ? 'start' : 'end' };
}

function withoutComments(text: string): string {
  return text.replaceAll(/<!--[\s\S]*?-->/g, '').trim();
}

function counts(items: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) map.set(item, (map.get(item) ?? 0) + 1);
  return map;
}

function length(count: number): string {
  return `${count.toLocaleString('en-US')} characters`;
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** The PR-body rules a repo sets in `harness.config.ts` (`prBody`). */
export interface BodyRules {
  /** Section headings (`##` or `###`) that must exist and hold content. */
  readonly headings: readonly string[];
  /** Whether the handoff section is required (default); a present one is never empty. */
  readonly handoff: boolean;
}

interface FrictionEntry {
  readonly index: number;
  readonly length: number;
  readonly value: string;
}

interface BodyLine {
  readonly text: string;
  readonly inFence: boolean;
  readonly ignored: boolean;
}

interface Marker {
  readonly name: string;
  readonly kind: 'start' | 'end';
}
