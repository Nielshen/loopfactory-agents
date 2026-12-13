/**
 * The format of acceptance suites, imported by a product as
 * `@nielshen/loopfactory/acceptance`. A suite file `acceptance/<slug>.spec.ts` exports
 * `suite = acceptance(slug, tests)`; each test's title is one acceptance
 * sentence of the spec, numbered as there (`1. The app starts and shows its
 * name.`). A further suite of the same issue names it:
 * `acceptance(slug, tests, { issue })`. A test drives the app through
 * `t.app()`, the handle of the adapter its project uses (`web` gives a
 * `WebApp`), and keeps costly setup across runs with `t.kept(name, build)`.
 */
import type { WebApp } from './web.ts';

/** Builds a suite; `options.project` names the `acceptance.projects` entry its tests drive. */
export function acceptance<App = WebApp>(
  slug: string,
  tests: readonly AcceptanceTest<App>[],
  options: SuiteOptions = {},
): AcceptanceSuite<App> {
  return { slug, tests, ...options };
}

/** A failed `t.check`: the test fails with its message. */
export class AcceptanceFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AcceptanceFailure';
  }
}

/** The app or its browser could not start: the run stops (exit 2). */
export class SetupFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupFailure';
  }
}

export interface AcceptanceSuite<App = WebApp> extends SuiteOptions {
  readonly slug: string;
  readonly tests: readonly AcceptanceTest<App>[];
}

export interface SuiteOptions {
  /** The issue whose open draft makes a failure pending; default the slug. */
  readonly issue?: string;
  /** The project in `acceptance.projects`; default the only one configured. */
  readonly project?: string;
}

export interface AcceptanceTest<App = WebApp> {
  /** The sentence, starting with its number: `3. <sentence>`. */
  readonly title: string;
  /** The test's own time limit; default `acceptance.limitMs` (120 s). */
  readonly limitMs?: number;
  /** Runs only with `--slow` or when its suite is named on the command line. */
  readonly slow?: boolean;
  readonly run: (t: AcceptanceContext<App>) => Promise<void>;
}

export interface AcceptanceContext<App = WebApp> {
  /** The adapter's handle on the app, started on first use and shared by the suite's tests. */
  readonly app: () => Promise<App>;
  /** Fails the test with `message` unless `condition` holds. */
  readonly check: (condition: boolean, message: string) => void;
  /**
   * A built fixture the suite reuses across runs: the first run calls
   * `build(dir)`, which may write state files into `dir` and answers plain
   * JSON; later runs on the same code get that answer back without building.
   * Built again on other code, with `--rebuild`, or when the code has
   * uncommitted changes (then it is not kept).
   */
  readonly kept: <T>(
    name: string,
    build: (dir: string) => Promise<T>,
  ) => Promise<T>;
}
