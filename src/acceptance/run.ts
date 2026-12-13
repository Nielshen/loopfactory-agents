/**
 * The acceptance runner: loads the suites in `acceptance/` (every suite or
 * the named ones), runs their tests in file and array order, each within its
 * limit, and reports each sentence as passed, failed, pending or skipped. A
 * failing test whose issue draft still exists (the issue is open) is
 * pending; otherwise it fails the run. A slow test runs only with `slow` or
 * when its suite is named. Time an adapter spends starting the app does not
 * count toward a test's limit; a test out of time may still run, but its
 * further calls on the app are refused.
 */
import { existsSync, readdirSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from '../check/shared.ts';
import { ADAPTERS } from './adapter.ts';
import type { Adapter, AdapterFactory, TestRef } from './adapter.ts';
import type { AcceptanceConfig } from './config.ts';
import { keptFixture } from './kept.ts';
import type { CodeKey } from './kept.ts';
import { AcceptanceFailure, SetupFailure } from './suite.ts';
import type {
  AcceptanceContext,
  AcceptanceSuite,
  AcceptanceTest,
} from './suite.ts';

const SUITE_DIR = 'acceptance';
const SUITE_SUFFIX = '.spec.ts';
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** A test's title starts with its sentence's number: `3. <sentence>`. */
const NUMBERED = /^(\d+)\.\s/;
const SLOW_SKIPPED = 'slow: run with --slow or name the suite';
const LIMIT_POLL_MS = 50;

export async function runAcceptance(options: RunOptions): Promise<RunReport> {
  const suites: AcceptanceSuite<unknown>[] = [];
  for (const slug of suiteSlugs(options.root, options.slugs))
    suites.push(await loadSuite(options.root, slug));
  const { only } = options;
  if (only !== undefined) checkOnly(only, options.slugs, suites);
  const adapters = new Map<string, Adapter>();
  const factories = options.adapters ?? ADAPTERS;
  const outDir = join(options.root, options.config.outDir);
  const results: TestResult[] = [];
  const videos = new Map<string, string>();
  const slow = options.slow === true || options.slugs.length > 0;
  const log = options.log ?? ((): undefined => undefined);
  let code: Promise<CodeKey> | undefined;
  const codeOnce = (): Promise<CodeKey> => {
    code ??= options.code();
    return code;
  };
  const adapterOf = (suite: AcceptanceSuite<unknown>): Adapter => {
    const name = projectOf(suite, options.config);
    const known = adapters.get(name);
    if (known !== undefined) return known;
    const entry = options.config.projects.get(name);
    const factory =
      entry === undefined ? undefined : factories.get(entry.adapter);
    if (entry === undefined || factory === undefined)
      throw new SetupFailure(
        `acceptance project ${name} names the unknown adapter ${entry?.adapter ?? ''}`,
      );
    const made = factory(entry.settings, {
      root: options.root,
      record: options.record,
      outDir,
      log,
    });
    adapters.set(name, made);
    return made;
  };
  const record = (result: TestResult): void => {
    results.push(result);
    options.onResult?.(result);
  };
  try {
    for (const suite of suites) {
      const suiteStart = Date.now();
      const loadStart = loadavg()[0] ?? 0;
      const draft = existsSync(
        join(
          options.root,
          options.issuesDir,
          `${suite.issue ?? suite.slug}.md`,
        ),
      );
      const session: { adapter?: Adapter } = {};
      for (const test of suite.tests) {
        const base = { slug: suite.slug, title: test.title };
        const number = sentenceNumber(test.title);
        if (
          only !== undefined &&
          (number === undefined || !only.includes(number))
        ) {
          record({
            ...base,
            status: 'skipped',
            message: `not in --only ${only.join(',')}`,
          });
          continue;
        }
        if (test.slow === true && !slow) {
          record({ ...base, status: 'skipped', message: SLOW_SKIPPED });
          continue;
        }
        try {
          await session.adapter?.startTest(base);
          await runTest(test, base, {
            limitMs: test.limitMs ?? options.config.limitMs,
            open: async (guard) => {
              let adapter = session.adapter;
              if (adapter === undefined) {
                adapter = adapterOf(suite);
                session.adapter = adapter;
                await adapter.startTest(base);
              }
              return adapter.open(base, guard);
            },
            kept: (name, build) =>
              keptFixture({
                dir: join(outDir, 'kept'),
                slug: suite.slug,
                name,
                rebuild: options.rebuild === true,
                code: codeOnce,
                build,
                log,
              }),
          });
          record({ ...base, status: 'passed' });
        } catch (error) {
          if (error instanceof SetupFailure) throw error;
          const message =
            error instanceof Error ? error.message : String(error);
          const diagnostics = await session.adapter?.diagnostics();
          record({
            ...base,
            status: draft ? 'pending' : 'failed',
            message:
              diagnostics === undefined
                ? message
                : `${message}\nDiagnostics:\n${diagnostics}`,
          });
        }
      }
      const video = await session.adapter?.endSuite(suite.slug);
      if (video !== undefined) videos.set(suite.slug, video);
      options.onSuite?.({
        slug: suite.slug,
        ms: Date.now() - suiteStart,
        loadStart,
        loadEnd: loadavg()[0] ?? 0,
        cores: availableParallelism(),
      });
    }
  } finally {
    for (const adapter of adapters.values()) await adapter.close();
  }
  return { results, videos };
}

/** `<slug>: suite took 83 s; load average 9.1 at start, 14.0 at end, on 14 cores`. */
export function suiteLine(times: SuiteTimes): string {
  return `${times.slug}: suite took ${String(Math.round(times.ms / 1000))} s; load average ${times.loadStart.toFixed(1)} at start, ${times.loadEnd.toFixed(1)} at end, on ${String(times.cores)} cores`;
}

/** The suites named, or every `acceptance/<slug>.spec.ts` in name order. */
function suiteSlugs(root: string, named: readonly string[]): string[] {
  if (named.length > 0) return [...named];
  const dir = join(root, SUITE_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(SUITE_SUFFIX))
    .map((name) => name.slice(0, -SUITE_SUFFIX.length))
    .filter((slug) => SLUG.test(slug))
    .toSorted();
}

async function loadSuite(
  root: string,
  slug: string,
): Promise<AcceptanceSuite<unknown>> {
  const file = join(root, SUITE_DIR, `${slug}${SUITE_SUFFIX}`);
  const shown = `${SUITE_DIR}/${slug}${SUITE_SUFFIX}`;
  if (!existsSync(file)) throw new UsageError(`no suite ${shown}`);
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(file).href);
  } catch (error) {
    throw new UsageError(
      `${shown} does not load: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const suite = isRecord(loaded) ? loaded.suite : undefined;
  if (
    !isRecord(suite) ||
    typeof suite.slug !== 'string' ||
    !Array.isArray(suite.tests) ||
    !suite.tests.every(isTest)
  )
    throw new UsageError(
      `${shown} must export suite = acceptance(slug, tests)`,
    );
  if (suite.slug !== slug)
    throw new UsageError(
      `${shown} names the slug ${suite.slug}; it must be ${slug}`,
    );
  for (const key of ['issue', 'project'] as const) {
    const value = suite[key];
    if (value !== undefined && (typeof value !== 'string' || !SLUG.test(value)))
      throw new UsageError(
        `${shown} names the ${key} ${JSON.stringify(value)}; it must be a slug`,
      );
  }
  return {
    slug,
    tests: suite.tests,
    ...(typeof suite.issue === 'string' ? { issue: suite.issue } : {}),
    ...(typeof suite.project === 'string' ? { project: suite.project } : {}),
  };
}

function isTest(value: unknown): value is AcceptanceTest<unknown> {
  return (
    isRecord(value) &&
    typeof value.title === 'string' &&
    typeof value.run === 'function'
  );
}

/** Refuses an `--only` that names no single suite or a sentence it lacks. */
function checkOnly(
  only: readonly number[],
  slugs: readonly string[],
  suites: readonly AcceptanceSuite<unknown>[],
): void {
  const [suite] = suites;
  if (slugs.length !== 1 || suite === undefined)
    throw new UsageError('--only needs exactly one suite named');
  const numbers = suite.tests.map((test) => sentenceNumber(test.title));
  const missing = only.filter((number) => !numbers.includes(number));
  if (missing.length > 0) {
    const offered = numbers.filter((number) => number !== undefined).join(', ');
    throw new UsageError(
      `${SUITE_DIR}/${suite.slug}${SUITE_SUFFIX} has no sentence ${missing.join(', ')}; it has ${offered === '' ? 'no numbered sentence' : offered}`,
    );
  }
}

/** The sentence number a test's title starts with, if any. */
export function sentenceNumber(title: string): number | undefined {
  const match = NUMBERED.exec(title);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The project a suite drives: its own, or the only one configured. */
function projectOf(
  suite: AcceptanceSuite<unknown>,
  config: AcceptanceConfig,
): string {
  if (suite.project !== undefined) {
    if (!config.projects.has(suite.project))
      throw new SetupFailure(
        `${suite.slug} names the project ${suite.project}, which acceptance.projects in harness.config.ts lacks`,
      );
    return suite.project;
  }
  const names = [...config.projects.keys()];
  const [only] = names;
  if (names.length !== 1 || only === undefined)
    throw new SetupFailure(
      `${suite.slug} calls t.app() but names no project, and acceptance.projects has ${names.length === 0 ? 'none' : names.join(', ')}`,
    );
  return only;
}

/** Runs one test within its limit; setup time inside `open` does not count. */
async function runTest(
  test: AcceptanceTest<unknown>,
  ref: TestRef,
  hooks: TestHooks,
): Promise<void> {
  const start = Date.now();
  let setupMs = 0;
  let settingUp = false;
  let over = false;
  const guard = (): void => {
    if (over)
      throw new AcceptanceFailure(
        `${ref.title}: out of time; its further calls are refused`,
      );
  };
  const context: AcceptanceContext<unknown> = {
    app: async () => {
      guard();
      const opened = Date.now();
      settingUp = true;
      try {
        return await hooks.open(guard);
      } finally {
        settingUp = false;
        setupMs += Date.now() - opened;
      }
    },
    check: (condition, message) => {
      if (!condition) throw new AcceptanceFailure(message);
    },
    kept: async (name, build) => {
      guard();
      return hooks.kept(name, build);
    },
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setInterval(() => {
      if (!settingUp && Date.now() - start - setupMs >= hooks.limitMs) {
        over = true;
        reject(
          new Error(
            `took longer than ${String(hooks.limitMs / 1000)} s; its further calls are refused`,
          ),
        );
      }
    }, LIMIT_POLL_MS);
  });
  try {
    await Promise.race([test.run(context), limit]);
  } finally {
    clearInterval(timer);
  }
}

/** A problem with the arguments or the suites: exit 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface RunOptions {
  /** Holds `acceptance/` and the issue drafts. */
  readonly root: string;
  readonly config: AcceptanceConfig;
  /** The issue drafts folder, relative to the root. */
  readonly issuesDir: string;
  /** Suites to run; every suite when empty. */
  readonly slugs: readonly string[];
  readonly record: boolean;
  /** Runs slow tests too; a suite named in `slugs` runs them anyway. */
  readonly slow?: boolean;
  /** Runs only these sentences (by number) of the one suite in `slugs`. */
  readonly only?: readonly number[];
  /** Builds kept fixtures again instead of reusing them. */
  readonly rebuild?: boolean;
  /** The code key kept fixtures are kept for, read once per run. */
  readonly code: () => Promise<CodeKey>;
  /** The adapters by name; default `ADAPTERS`. */
  readonly adapters?: ReadonlyMap<string, AdapterFactory>;
  readonly log?: (line: string) => void;
  readonly onResult?: (result: TestResult) => void;
  readonly onSuite?: (times: SuiteTimes) => void;
}

export interface RunReport {
  readonly results: readonly TestResult[];
  /** Each suite's recording, by slug. */
  readonly videos: ReadonlyMap<string, string>;
}

export interface TestResult {
  readonly slug: string;
  readonly title: string;
  readonly status: 'passed' | 'failed' | 'pending' | 'skipped';
  readonly message?: string;
}

export interface SuiteTimes {
  readonly slug: string;
  readonly ms: number;
  readonly loadStart: number;
  readonly loadEnd: number;
  readonly cores: number;
}

interface TestHooks {
  readonly limitMs: number;
  readonly open: (guard: () => void) => Promise<unknown>;
  readonly kept: <T>(
    name: string,
    build: (dir: string) => Promise<T>,
  ) => Promise<T>;
}
