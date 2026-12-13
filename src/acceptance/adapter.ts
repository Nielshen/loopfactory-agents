/**
 * The seam between the acceptance runner and a target: one adapter per kind
 * of project (`web` now, `android` later). The runner creates an adapter per
 * project on first use, tells it when suites and tests start and end, and
 * hands its handle to the tests through `t.app()`; everything about the
 * target (servers, browsers, devices, recordings) stays behind it.
 */
import { webAdapter } from './web.ts';

/** The adapters by the name a project's `adapter` key gives. */
export const ADAPTERS: ReadonlyMap<string, AdapterFactory> = new Map([
  ['web', webAdapter],
]);

/** Builds an adapter from its project entry; throws on a bad entry. */
export type AdapterFactory = (
  settings: Readonly<Record<string, unknown>>,
  run: AdapterRun,
) => Adapter;

export interface Adapter {
  /**
   * The handle the test drives; the first call in a suite starts the app
   * (and its recording). Every call on the handle first runs `guard`, which
   * throws once the test is out of time.
   */
  readonly open: (test: TestRef, guard: () => void) => Promise<unknown>;
  /** A test starts: a chapter in the suite's recording, if one runs. */
  readonly startTest: (test: TestRef) => Promise<void>;
  /** The suite ended: closes its sessions; the recording's file, if one was made. */
  readonly endSuite: (slug: string) => Promise<string | undefined>;
  /** What the app reported lately (errors), added to a failed test's message. */
  readonly diagnostics: () => Promise<string | undefined>;
  /** Stops everything the adapter started. */
  readonly close: () => Promise<void>;
}

interface AdapterRun {
  /** The repo root. */
  readonly root: string;
  /** Records each suite into a clip (.webm or .mp4) in `outDir`, with a chapter per test where the target can show one. */
  readonly record: boolean;
  /** Absolute folder for recordings and logs. */
  readonly outDir: string;
  readonly log: (line: string) => void;
}

export interface TestRef {
  readonly slug: string;
  readonly title: string;
}
