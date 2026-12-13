/**
 * Recipe mutation for "evolve" questions: pure, seeded, no I/O. The server
 * turns a base recipe plus a MutationSpec into N children; a preview page renders
 * each from `?recipe=<base64url JSON>`.
 */
import type { EvolveQuestion, MutationSpec, ReviewOption } from './types.ts';

/** Options per evolve generation when a question names no `count`. */
export const DEFAULT_COUNT = 4;

/**
 * The generation after `question`, bred from its option `pick` with `seed`,
 * or undefined when `pick` is not among its options.
 */
export function nextGeneration(
  question: EvolveQuestion,
  pick: string,
  seed: number,
): EvolveQuestion | undefined {
  const picked = question.options?.find((option) => option.id === pick);
  if (picked === undefined) return undefined;
  const generation = (question.generation ?? 1) + 1;
  return {
    id: `${question.id.replace(/-g\d+$/, '')}-g${String(generation)}`,
    type: 'evolve',
    title: `${question.title.replace(/ · Generation \d+$/, '')} · Generation ${String(generation)}`,
    ...(question.context === undefined ? {} : { context: question.context }),
    pageUrl: question.pageUrl,
    base: picked.recipe,
    spec: question.spec,
    ...(question.count === undefined ? {} : { count: question.count }),
    seed,
    generation,
    options: propose(
      picked.recipe,
      question.spec,
      question.pageUrl,
      question.count ?? DEFAULT_COUNT,
      seed,
    ),
  };
}

/** `count` children of `base` as options with the page URL carrying the recipe. */
export function propose(
  base: unknown,
  spec: MutationSpec,
  pageUrl: string,
  count: number,
  seed: number,
): ReviewOption[] {
  if (!isOptionCount(count))
    throw new RangeError(
      `count must be an integer from 1 to 6, not ${String(count)}`,
    );
  const random = rng(seed);
  const options: ReviewOption[] = [];
  const separator = pageUrl.includes('?')
    ? pageUrl.endsWith('?') || pageUrl.endsWith('&')
      ? ''
      : '&'
    : '?';
  for (let i = 0; i < count; i++) {
    const { recipe, changes } = mutate(base, spec, random);
    const param = pageUrl.endsWith('recipe=') ? '' : `${separator}recipe=`;
    options.push({
      id: `g${String(seed)}-${String(i + 1)}`,
      label: `Proposal ${String(i + 1)}`,
      description: describeChanges(changes),
      url: `${pageUrl}${param}${encodeRecipe(recipe)}`,
      recipe,
    });
  }
  return options;
}

/** A seeded random source in [0, 1) (mulberry32): the same seed gives the same children. */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** One child: a deep copy of `base` with a seeded share of the spec's fields moved. */
export function mutate(
  base: unknown,
  spec: MutationSpec,
  random: () => number,
): Proposal {
  const recipe: unknown = structuredClone(base);
  const rate = spec.rate ?? 0.5;
  const changes: Change[] = [];
  const fields: (() => void)[] = [];
  for (const [path, rule] of Object.entries(spec.numeric ?? {})) {
    fields.push(() => {
      const from = getPath(recipe, path);
      if (typeof from !== 'number') return;
      const decimals = rule.decimals ?? 3;
      let to = from + (random() * 2 - 1) * rule.step;
      if (rule.min !== undefined) to = Math.max(rule.min, to);
      if (rule.max !== undefined) to = Math.min(rule.max, to);
      to = Number(to.toFixed(decimals));
      if (to === from) return;
      setPath(recipe, path, to);
      changes.push({ path, from, to });
    });
  }
  for (const [path, values] of Object.entries(spec.enum ?? {})) {
    fields.push(() => {
      const from = getPath(recipe, path);
      const others = values.filter((v) => v !== from);
      if (others.length === 0) return;
      const to = others[Math.floor(random() * others.length)];
      setPath(recipe, path, to);
      changes.push({ path, from, to });
    });
  }
  // Pick a share of the fields; at least one so every child differs.
  const picked = fields.filter(() => random() < rate);
  if (picked.length === 0 && fields.length > 0) {
    const one = fields[Math.floor(random() * fields.length)];
    if (one) picked.push(one);
  }
  for (const apply of picked) apply();
  return { recipe, changes };
}

/** Sets the value at a dot path whose parent exists; otherwise does nothing. */
function setPath(root: unknown, dotPath: string, value: unknown): void {
  const keys = dotPath.split('.');
  const last = keys.pop() ?? '';
  const parent = keys.length === 0 ? root : getPath(root, keys.join('.'));
  if (Array.isArray(parent)) parent[Number.parseInt(last, 10)] = value;
  else if (isObject(parent)) parent[last] = value;
}

/** The value at a dot path (`body.height`, `parts.2.colour`). */
function getPath(root: unknown, dotPath: string): unknown {
  let current: unknown = root;
  for (const key of dotPath.split('.')) {
    if (Array.isArray(current)) current = current[Number.parseInt(key, 10)];
    else if (isObject(current)) current = current[key];
    else return undefined;
  }
  return current;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export interface Proposal {
  recipe: unknown;
  changes: Change[];
}

function encodeRecipe(recipe: unknown): string {
  return Buffer.from(JSON.stringify(recipe), 'utf8').toString('base64url');
}

function describeChanges(changes: Change[]): string {
  if (changes.length === 0) return 'unchanged';
  return changes
    .map((c) => `${c.path}: ${String(c.from)} → ${String(c.to)}`)
    .join(' · ');
}

interface Change {
  path: string;
  from: unknown;
  to: unknown;
}

/**
 * Whether `count` is a valid option count of an evolve question: missing
 * (the default) or an integer from 1 to 6.
 */
export function isOptionCount(count: unknown): boolean {
  return (
    count === undefined ||
    (typeof count === 'number' &&
      Number.isInteger(count) &&
      count >= 1 &&
      count <= 6)
  );
}
