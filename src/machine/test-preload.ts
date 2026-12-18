/**
 * The `bun test` preload (`bunfig.toml`): gives the run a temp root of its
 * own, `lf-test-run-…`, so parallel runs never see each other's dirs, and
 * fails the run when a test leaves a dir of the harness's prefixes in it
 * (`./temp-prefixes.ts`). The root goes at the end either way, tool-made
 * leftovers (`bun`, `git`, `oxlint` scratch) with it; a root left by a
 * killed run is a `lf-test-` dir that `machine --leftovers --clean` removes.
 */
import { afterAll, afterEach, beforeEach } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESS_TEMP_PREFIXES, testPrefix } from './temp-prefixes.ts';
import { enterTest, leaveRun, leaveTest } from './test-temp.ts';

const root = mkdtempSync(join(tmpdir(), testPrefix('run-')));
process.env.TMPDIR = root;
inheritEnv();
process.once('exit', () => rmSync(root, { recursive: true, force: true }));

beforeEach(enterTest);
afterEach(leaveTest);
afterAll(async () => {
  await leaveRun();
  const left = readdirSync(root).filter((name) =>
    HARNESS_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
  rmSync(root, { recursive: true, force: true });
  if (left.length > 0)
    throw new Error(
      `tests left ${left.length} temp dir(s) behind: ${left.sort().join(', ')}. Make them with testTempDir (src/machine/test-temp.ts), which removes them.`,
    );
});

/**
 * `Bun.spawn` without `env` passes the environment the process started
 * with, not `process.env`: without this, children would still write to the
 * shared temp dir.
 */
function inheritEnv(): void {
  const { spawn, spawnSync } = Bun;
  type SpawnArgs = Parameters<typeof spawn>;
  type SpawnSyncArgs = Parameters<typeof spawnSync>;
  Object.assign(Bun, {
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
