/**
 * Shared shapes of the review app (`loopfactory review`, look-review skill): round
 * manifests under `<root>/rounds/<round-id>.json` and answers appended as JSON
 * lines to `<root>/answers.jsonl`.
 */
/** One pickable option of a question. */

export interface ReviewRound {
  id: string;
  title: string;
  note?: string;
  /** Rounds are listed by ascending order (default 100), then id; the app opens the first. */
  order?: number;
  questions: ReviewQuestion[];
}

export type ReviewQuestion = PickQuestion | EvolveQuestion;

/**
 * A hand-written comparison: 2–6 options with images, clips or live URLs, or
 * one option shown full width (an acceptance clip, acceptance-round.ts).
 */
export interface PickQuestion extends QuestionBase {
  type?: 'pick';
  options: ReviewOption[];
}

/**
 * The server proposes `count` mutated recipes of `base`; each option is the
 * preview page `pageUrl` + base64url(JSON recipe) in `?recipe=`. The pick becomes
 * the base of the next generation (`POST /api/evolve/next`).
 */
export interface EvolveQuestion extends QuestionBase {
  type: 'evolve';
  pageUrl: string;
  base: unknown;
  spec: MutationSpec;
  /** Options per generation: an integer from 1 to 6 (default 4). */
  count?: number;
  seed?: number;
  generation?: number;
  /** Filled in by the server when the round is first read. */
  options?: ReviewOption[];
}

export interface ReviewOption {
  id: string;
  label: string;
  description?: string;
  /**
   * Absolute path of an image on disk, inside one of the roots the server
   * serves; with `video`, the poster shown before the clip plays.
   */
  image?: string;
  /**
   * Absolute path of a short clip (.webm or .mp4) inside an image root, shown
   * muted, looping and autoplaying with controls. A round with another value
   * here is not listed.
   */
  video?: string;
  /** A live page (iframe), shown only when reachable; otherwise `image` is the fallback. */
  url?: string;
  /** Evolve questions: the recipe this option renders. */
  recipe?: unknown;
}

/**
 * Which fields of a recipe may change and how. Paths are dot paths into the
 * recipe (`body.height`, `parts.0.colour`).
 */
export interface MutationSpec {
  numeric?: Record<string, NumericMutation>;
  enum?: Record<string, readonly string[]>;
  /** Share of listed fields that change per child, 0..1 (default 0.5). */
  rate?: number;
}

/** Numeric field: changes by at most `step` (absolute), clamped to [min, max]. */
interface NumericMutation {
  step: number;
  min?: number;
  max?: number;
  /** Round to this many decimals (default 3). */
  decimals?: number;
}

interface QuestionBase {
  id: string;
  title: string;
  /** Optional sentence shown under the title. */
  context?: string;
  /** Comparison sheets shown small under the context, enlargeable. */
  contextImages?: string[];
}

/** One line of answers.jsonl; the latest line per (round, question) wins. */
export interface ReviewAnswer {
  round: string;
  question: string;
  favourite: string | null;
  alsoGood: string[];
  bad: string[];
  comment: string;
  skipped: boolean;
  timestamp: string;
}

export interface RoundSummary {
  id: string;
  order: number;
  title: string;
  questions: number;
  answered: number;
}
