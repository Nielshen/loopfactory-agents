/**
 * The `bun test` preload (`bunfig.toml`): gives the run a temp root of its
 * own, `lf-test-run-…`, so parallel runs never see each other's dirs, and
 * fails the run when a test leaves an entry of the harness's prefixes in it
 * (`./temp-prefixes.ts`). The root goes at the end either way, with what
 * tools left in it (Playwright profiles), and on SIGINT or SIGTERM. A root a
 * killed run left behind is swept by the next run once it is an hour old
 * and its owner process is gone (`sweepRunRoots`).
 *
 * It also marks the run as a test (`Symbol.for('loopfactory.under-test')`
 * on `globalThis`), so the kit template fetch stays offline, and turns off
 * git's automatic maintenance for the processes the tests start
 * (`./test-git.ts`).
 *
 * Under `bun test --parallel` Bun evaluates the preload once per test file:
 * root, hooks and the leftover check are then per file.
 */
import { afterAll, afterEach, beforeEach } from 'bun:test';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { HARNESS_TEMP_PREFIXES } from './temp-prefixes.ts';
import { withoutGitMaintenance } from './test-git.ts';
import {
  enterTest,
  leaveRun,
  leaveTest,
  makeRunRoot,
  removeTreeSync,
  sweepRunRoots,
} from './test-temp.ts';

/** Marks a `Bun` whose spawns already inherit `process.env`. */
const INHERITS = Symbol.for('loopfactory.test-preload.inherit-env');
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 } as const;

// The mark `fetchKitTemplate` reads (src/kit-template.ts): a test is running.
Object.assign(globalThis, { [Symbol.for('loopfactory.under-test')]: true });
sweepRunRoots(tmpdir());
const root = makeRunRoot(tmpdir());
const removeRoot = (): void => removeTreeSync(root);
/** At exit or on a signal: a root that stays is swept by a later run. */
const tryRemoveRoot = (): void => {
  try {
    removeRoot();
  } catch {
    // sweepRunRoots removes it once its owner is gone
  }
};
process.env.TMPDIR = root;
Object.assign(process.env, withoutGitMaintenance(process.env));
inheritEnv();
const onSignal = (signal: NodeJS.Signals): void => {
  tryRemoveRoot();
  process.exit(SIGNAL_EXIT[signal as keyof typeof SIGNAL_EXIT]);
};
process.once('exit', tryRemoveRoot);
for (const signal of Object.keys(SIGNAL_EXIT)) process.once(signal, onSignal);

beforeEach(enterTest);
afterEach(leaveTest);
afterAll(async () => {
  await leaveRun();
  const left = readdirSync(root).filter((name) =>
    HARNESS_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
  process.off('exit', tryRemoveRoot);
  for (const signal of Object.keys(SIGNAL_EXIT)) process.off(signal, onSignal);
  if (left.length > 0) {
    tryRemoveRoot();
    throw new Error(
      `tests left ${left.length} temp entries behind: ${left.sort().join(', ')}. Make dirs with testTempDir (src/machine/test-temp.ts), which removes them.`,
    );
  }
  removeRoot();
});

/**
 * `Bun.spawn` without `env` passes the environment the process started
 * with, not `process.env`: without this, children would still write to the
 * shared temp dir.
 */
function inheritEnv(): void {
  if (INHERITS in Bun) return;
  const { spawn, spawnSync } = Bun;
  type SpawnArgs = Parameters<typeof spawn>;
  type SpawnSyncArgs = Parameters<typeof spawnSync>;
  Object.assign(Bun, {
    [INHERITS]: true,
    spawn: (...args: SpawnArgs) => spawn(...(withEnv(args) as SpawnArgs)),
    spawnSync: (...args: SpawnSyncArgs) =>
      spawnSync(...(withEnv(args) as SpawnSyncArgs)),
  });
}

/** The arguments of a `Bun.spawn` call, `process.env` filled in as `env`. */
function withEnv(args: readonly unknown[]): unknown[] {
  const [first, second] = args;
  if (Array.isArray(first)) {
    const options = (second ?? {}) as SpawnOptions;
    return [first, { ...options, env: options.env ?? process.env }];
  }
  const options = first as SpawnOptions;
  return [{ ...options, env: options.env ?? process.env }];
}

interface SpawnOptions {
  readonly env?: Record<string, string | undefined>;
}
