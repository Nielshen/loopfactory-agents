/**
 * Structure checks of a pull request description: the generated sections'
 * markers, the required headings with content under them and above the
 * handoff, the handoff section with its `Friction:` line (`none`, or a lesson
 * draft of what cost extra rounds), its `Lesson:` lines (each `none`, or a
 * lesson with the rule that holds it or the reason no rule can) and GitHub's
 * length limit. A write checks only what it would break (`writeProblems`);
 * `bodyProblems` checks a whole body. The `Interface:` line a pull request
 * that changes an interface snapshot needs is checked by the `interfaces`
 * rule (`interfaceProblems`).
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
/**
 * The handoff's `Lesson:` lines, in any case: plain, quoted, as a list item,
 * or bold (`- **Lesson:** none`); group 1 is its value.
 */
const LESSON =
  /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__)?lesson(?:\*\*|__)?[ \t]*:(?:\*\*|__)?(.*)$/i;
/**
 * `<lesson> → rule: <where>` or `<lesson> → no rule possible: <reason>`;
 * `->` and `no-rule:` count too. Groups: the lesson, the form, the rest.
 */
const LESSON_FORM =
  /^(.*?)[ \t]*(?:→|->)[ \t]*(rule|no[- ]rule(?:[ \t]+possible)?)[ \t]*:[ \t]*(.*)$/i;
/**
 * Places a rule can be named by: a pull request or issue (`#12`, `repo#12`,
 * `owner/repo#12`, a URL), a path or rule id in backticks, or a bare path
 * with a file name (`src/check/lessons.ts`). `isPlace` refuses the
 * placeholders among them.
 */
const RULE_PLACES =
  /(?<![\w&])(?:[\w.-]+\/)?[\w.-]*#\d+\b|https?:\/\/\S+|`[^`]*`|(?<![\w/])[\w.-]+(?:\/[\w.-]+)*\/[\w-]+\.\w+(?![\w/])/g;
/** Text that stands in for a rule or a reason not written yet. */
const PLACEHOLDER_WORDS = String.raw`tbd|tba|todo|fixme|wip|later|soon|n\/?a|none|nothing|unknown|placeholder|xxx+|see below|see above|i don'?t know|don'?t know|dunno|not sure`;
const PLACEHOLDER = new RegExp(
  String.raw`^(?:${PLACEHOLDER_WORDS}|\?+|-+|\.+|…)$`,
  'i',
);
/** A rule, reason or backticked place that starts with a placeholder word (`TODO, see a/b.c`). */
const PLACEHOLDER_START = new RegExp(
  String.raw`^(?:${PLACEHOLDER_WORDS})(?!\p{L})`,
  'iu',
);
/** A reason has at least this many words with letters in them. */
const MIN_REASON_WORDS = 3;
const LESSON_FILL =
  '"→ rule: <where>" (a pull request such as #12 or repo#12, open counts; a path; a rule id in backticks), or "→ no rule possible: <why>, and what catches it instead"';
/**
 * A pull request's `Interface:` line, in any case: plain, quoted, as a list
 * item, or bold; group 1 is its value.
 */
const INTERFACE =
  /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__)?interface(?:\*\*|__)?[ \t]*:(?:\*\*|__)?(.*)$/i;
const INTERFACE_FILL =
  'write "Interface: <what was added, changed or removed, and who must follow>" with your own words in place of the angle brackets';
/** An `Interface:` value that denies a change the snapshot shows. */
const NO_CHANGE =
  /^(?:none|unchanged|no(?:thing)?(?:[ \t]+\w+)?[ \t]+changes?d?)\.?$/i;
/** A template slot left in: `<what changed>` or `[what changed]`, with a space inside. */
const SLOT = /<[a-z][a-z ,]* [a-z ,]*>|\[[a-z][a-z ,]* [a-z ,]*\]/i;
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
          'Lesson: none',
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
  if (rules.lessons !== 'warn') problems.push(...lessonProblems(body));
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

/**
 * Warnings about a body that still works: its length near the limit, and
 * its `Lesson:` problems where `rules.lessons` is `warn`.
 */
export function bodyWarnings(body: string, rules?: BodyRules): string[] {
  return [
    ...(body.length > BODY_WARN
      ? [
          `the body is ${length(body.length)}, near GitHub's limit of ${length(BODY_LIMIT)}; ${SHORTEN}`,
        ]
      : []),
    ...(rules?.lessons === 'warn' ? lessonProblems(body) : []),
  ];
}

/**
 * What is wrong with the `Lesson:` lines of a body's handoff: a lesson with
 * neither the rule that holds it nor the reason no rule can. A body without
 * a readable handoff section has none to check.
 */
export function lessonProblems(body: string): string[] {
  let section: string | undefined;
  try {
    section = readSection(body, 'handoff');
  } catch {
    return [];
  }
  return lessonsOf(section ?? '').flatMap((lesson) =>
    lesson.form === 'invalid' ? [lesson.problem] : [],
  );
}

/** The `Lesson:` lines of a handoff outside fenced code and HTML comments, parsed. */
export function lessonsOf(section: string): Lesson[] {
  const skipped = [...fencedRanges(section), ...commentRanges(section)];
  return [...section.matchAll(/^.*$/gm)]
    .filter((line) => !inRanges(line.index, skipped))
    .flatMap((line) => {
      const value = LESSON.exec(line[0])?.[1];
      return value === undefined ? [] : [parseLesson(value)];
    });
}

/** One `Lesson:` value: `none`, a lesson with its rule, or one with the reason it has none. */
export function parseLesson(raw: string): Lesson {
  const value = withoutComments(raw)
    .replaceAll(/^(?:\*\*|__)|(?:\*\*|__)$/g, '')
    .trim();
  if (/^none\.?$/i.test(value)) return { form: 'none' };
  if (value === '')
    return invalid(
      '',
      `a "Lesson:" line of the handoff is empty: write "Lesson: none", or the lesson followed by ${LESSON_FILL}`,
    );
  const match = LESSON_FORM.exec(value);
  if (match === null)
    return invalid(
      value,
      `the lesson "${value}" names no rule: append ${LESSON_FILL}`,
    );
  const [, text = '', form = '', rest = ''] = match;
  if (!/\p{L}/u.test(text) || PLACEHOLDER.test(text))
    return invalid(
      value,
      `the "Lesson:" line "${value}" names no lesson before the arrow: say what was learned`,
    );
  if (/^rule$/i.test(form))
    return namesPlace(rest)
      ? { form: 'rule', text, rule: rest, refs: pullRequestRefs(rest) }
      : invalid(
          text,
          `the lesson "${text}" says where its rule is, but names no place: after "rule:" give a pull request (#12, repo#12 or its URL), a path with a file name, or a rule id in backticks, not a placeholder`,
        );
  return isReason(rest)
    ? { form: 'no-rule', text, reason: rest }
    : invalid(
        text,
        `the lesson "${text}" says no rule is possible but not why: give the reason in at least ${MIN_REASON_WORDS} words, and what catches it instead`,
      );
}

/** Whether the text after `rule:` names a real place, and does not start with a placeholder. */
function namesPlace(rest: string): boolean {
  if (PLACEHOLDER_START.test(rest)) return false;
  return [...rest.matchAll(RULE_PLACES)].some((match) => isPlace(match[0]));
}

function isPlace(place: string): boolean {
  if (place.startsWith('`')) {
    const inner = place.slice(1, -1).trim();
    return (
      /\p{L}/u.test(inner) &&
      !PLACEHOLDER.test(inner) &&
      !PLACEHOLDER_START.test(inner)
    );
  }
  const number = /#(\d+)$/.exec(place)?.[1];
  return number === undefined || Number(number) > 0;
}

/**
 * What is wrong with a body whose pull request changes the interface
 * snapshots `changed` (`src/check/interfaces.ts`): it needs an `Interface:`
 * line that says what changed in at least `MIN_REASON_WORDS` words, and
 * none that says `none`. Nothing when no snapshot changed.
 */
export function interfaceProblems(
  body: string,
  changed: readonly string[],
): string[] {
  if (changed.length === 0) return [];
  const snapshots = changed.join(', ');
  const values = interfaceLinesOf(body);
  if (values.length === 0)
    return [
      `the interface snapshot ${snapshots} changed: add an "Interface:" line to the body that says what changed and who must follow (${INTERFACE_FILL})`,
    ];
  const said = values.find((value) => NO_CHANGE.test(value));
  if (said !== undefined)
    return [
      `the body says "Interface: ${said}", but the interface snapshot ${snapshots} changed: say what changed (${INTERFACE_FILL})`,
    ];
  return values.some((value) => isReason(value) && !hasSlot(value))
    ? []
    : [
        `the "Interface:" line "${values[0] ?? ''}" does not say what changed in ${snapshots}: give it in at least ${MIN_REASON_WORDS} words of your own (${INTERFACE_FILL})`,
      ];
}

/**
 * Whether a value still holds a template slot (`<what changed>`,
 * `[what changed]`) outside inline code and the text of a markdown link,
 * where angle and square brackets are ordinary.
 */
export function hasSlot(value: string): boolean {
  return SLOT.test(
    value.replaceAll(/`[^`]*`/g, ' ').replaceAll(/\[[^\]]*\]\([^)]*\)/g, ' '),
  );
}

/**
 * The values of a body's `Interface:` lines outside fenced code and HTML
 * comments, in any case: plain, quoted, as a list item, or bold.
 */
export function interfaceLinesOf(body: string): string[] {
  const skipped = [...fencedRanges(body), ...commentRanges(body)];
  return [...body.matchAll(/^.*$/gm)]
    .filter((line) => !inRanges(line.index, skipped))
    .flatMap((line) => {
      const value = INTERFACE.exec(line[0])?.[1];
      return value === undefined
        ? []
        : [
            withoutComments(value)
              .replaceAll(/^(?:\*\*|__)|(?:\*\*|__)$/g, '')
              .trim(),
          ];
    });
}

/**
 * Whether a text gives a reason: at least `MIN_REASON_WORDS` words with
 * letters, not a placeholder and not starting with one.
 */
export function isReason(text: string): boolean {
  const trimmed = text.trim();
  if (PLACEHOLDER.test(trimmed) || PLACEHOLDER_START.test(trimmed))
    return false;
  const words = trimmed.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  return words.length >= MIN_REASON_WORDS;
}

/**
 * The pull requests a text names: `#12`, `repo#12`, `owner/repo#12` and
 * `https://github.com/owner/repo/pull/12`, each as written.
 */
export function pullRequestRefs(text: string): string[] {
  return [
    ...text.matchAll(
      /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+|(?<![\w&/])(?:[\w.-]+\/)?[\w.-]*#\d+\b/g,
    ),
  ].map((match) => match[0]);
}

function invalid(text: string, problem: string): Lesson {
  return { form: 'invalid', text, problem };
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
  const kept = rest
    .split('\n')
    .filter((line) => !LESSON.test(line))
    .join('\n');
  return withoutComments(kept) === '' ? undefined : text;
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
  /**
   * How a `Lesson:` line without a rule or a reason counts: `error` (the
   * default) fails, `warn` prints it. `harness.config.ts` sets it from
   * `check.lint`; `check` runs an agent at `error` (`effectiveLint`).
   */
  readonly lessons?: 'error' | 'warn';
}

/** A parsed `Lesson:` line of a handoff. */
export type Lesson =
  | { readonly form: 'none' }
  | {
      readonly form: 'rule';
      readonly text: string;
      /** Everything after `rule:`. */
      readonly rule: string;
      /** The pull requests it names (`pullRequestRefs`). */
      readonly refs: readonly string[];
    }
  | { readonly form: 'no-rule'; readonly text: string; readonly reason: string }
  | {
      readonly form: 'invalid';
      readonly text: string;
      readonly problem: string;
    };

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
