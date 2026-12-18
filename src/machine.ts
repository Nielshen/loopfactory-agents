import { tmpdir } from 'node:os';
import type { Io } from './check.ts';
import { configSection, readHarnessConfig } from './harness-config.ts';
/**
 * `loopfactory machine`: whether this machine can take more agents, and
 * what parallel agents left on its disk (ADR 0015).
 *
 *   loopfactory machine [--json]
 *   loopfactory machine --leftovers [--clean] [--scratch <dir>] [--json]
 *
 * Without flags it samples load against the cores, memory pressure, free
 * disk of the working volume and the agent-heavy processes (`claude`, `bun
 * test`, `cargo`, `rustc`), in well under a second and without network, and
 * ends in a verdict: `ok`, `throttle` (how many more agents are safe to
 * start) or `stop` (start none, clean up first). The thresholds are
 * `machine` in `harness.config.ts` (`src/machine/verdict.ts`).
 *
 * `--leftovers` lists cleanup candidates with their sizes
 * (`src/machine/leftovers.ts`); `--clean` removes only the safe classes,
 * clean merged worktrees and the harness's own temp dirs idle
 * `machine.leftoverHours`, never a dirty worktree or anything modified in
 * the last hour, and prints what it removed and the space freed (with
 * `--json`, the removals, the leftovers it kept and why, as data).
 *
 * Exit codes: 0 `ok` or `throttle`, or leftovers listed or cleaned; 1 `stop`,
 * or a removal failed; 2 usage error or a bad `machine` setting.
 */
import { cleanLeftovers } from './machine/clean.ts';
import { findLeftovers, formatBytes } from './machine/leftovers.ts';
import type { Leftover } from './machine/leftovers.ts';
import { takeSample } from './machine/sample.ts';
import {
  judgeMachine,
  looserThanDefaults,
  parseMachineConfig,
  verdictLine,
} from './machine/verdict.ts';
import type { Sample, Thresholds, Verdict } from './machine/verdict.ts';
import { mainCheckout } from './worktree.ts';
import type { Env } from './worktree.ts';

const USAGE =
  'usage: loopfactory machine [--json] | machine --leftovers [--clean] [--scratch <dir>] [--json]';
const GB = 1e9;
/** Leftovers under this size are summed per class in the text report. */
const SMALL_BYTES = 1e6;

export async function machine(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const options = parseMachineArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  let limits: Thresholds;
  let disposable: readonly string[] = [];
  try {
    const root = (await mainCheckout(cwd, env)) ?? cwd;
    limits = parseMachineConfig(await configSection(root, 'machine'));
    if (options.leftovers)
      disposable = (await readHarnessConfig(root)).sweepDisposable;
  } catch (error) {
    io.error(
      `machine: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }
  if (options.leftovers)
    return leftovers(options, { cwd, env, limits, disposable }, io);
  const sample = await takeSample({ cwd, detail: true });
  const verdict = judgeMachine(sample, limits);
  const notices = machineNotices(limits, env);
  if (options.json)
    io.log(
      JSON.stringify(
        { ...verdict, notices, sample, thresholds: limits },
        undefined,
        2,
      ),
    );
  else {
    for (const line of report(sample, verdict, limits)) io.log(line);
    for (const notice of notices) io.log(`  note    ${notice}`);
  }
  return verdict.verdict === 'stop' ? 1 : 0;
}

export function parseMachineArgs(
  args: readonly string[],
): MachineArgs | undefined {
  let json = false;
  let leftovers = false;
  let clean = false;
  let scratch: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') json = true;
    else if (arg === '--leftovers') leftovers = true;
    else if (arg === '--clean') clean = true;
    else if (arg === '--scratch' && isValue(args[index + 1])) {
      scratch = args[index + 1];
      index += 1;
    } else return undefined;
  }
  if ((clean || scratch !== undefined) && !leftovers) return undefined;
  return { json, leftovers, clean, scratch };
}

/**
 * What weakens the guard, for the owner to see: the switch that silences
 * it, and settings looser than the defaults.
 */
export function machineNotices(limits: Thresholds, env: Env): string[] {
  const notices: string[] = [];
  if (env.LOOPFACTORY_MACHINE_GUARD === 'off')
    notices.push(
      'LOOPFACTORY_MACHINE_GUARD=off: the guard hook is silent (set in the environment or a project settings file)',
    );
  const looser = looserThanDefaults(limits);
  if (looser.length > 0)
    notices.push(
      `harness.config.ts sets machine looser than the defaults: ${looser.join(', ')}`,
    );
  return notices;
}

/** The report's lines: the verdict first, then one line per reading. */
export function report(
  sample: Sample,
  verdict: Verdict,
  limits: Thresholds,
): string[] {
  const lines = [`machine: ${verdictLine(verdict)}`];
  lines.push(
    `  cpu     load ${sample.load1.toFixed(1)} (5 min ${sample.load5.toFixed(1)}) on ${sample.cores} cores; throttle above ${limits.throttleLoadPerCore * sample.cores}, stop above ${limits.stopLoadPerCore * sample.cores}`,
  );
  const memory = sample.memory;
  lines.push(
    memory === undefined
      ? '  memory  no reading'
      : `  memory  pressure ${memory.level ?? 'unknown'}, ${memory.freePercent ?? '?'}% free of ${(memory.totalBytes / GB).toFixed(0)} GB (${memory.source})`,
  );
  const disk = sample.disk;
  lines.push(
    disk === undefined
      ? '  disk    no reading'
      : `  disk    ${(disk.freeBytes / GB).toFixed(1)} GB free on ${disk.path}; throttle under ${limits.throttleFreeDiskGb}, stop under ${limits.stopFreeDiskGb}`,
  );
  const counts = sample.processes;
  if (counts !== undefined)
    lines.push(
      `  procs   claude ${counts.claude}, bun test ${counts.bunTest}, cargo ${counts.cargo}, rustc ${counts.rustc}`,
    );
  if (verdict.verdict !== 'ok')
    lines.push(
      '  next    `loopfactory machine --leftovers` lists what to clean; `--clean` removes the safe part',
    );
  return lines;
}

async function leftovers(
  options: MachineArgs,
  context: LeftoverContext,
  io: Io,
): Promise<number> {
  const leftoverOptions = {
    cwd: context.cwd,
    env: context.env,
    now: Date.now(),
    leftoverHours: context.limits.leftoverHours,
    tmpDir: tmpdir(),
    scratch: options.scratch,
    disposable: context.disposable,
  };
  const found = await findLeftovers(leftoverOptions);
  if (options.json) {
    if (!options.clean) {
      io.log(JSON.stringify({ leftovers: found }, undefined, 2));
      return 0;
    }
    const silent = { log: () => undefined, error: () => undefined };
    const result = await cleanLeftovers(found, leftoverOptions, silent);
    io.log(JSON.stringify({ leftovers: found, ...result }, undefined, 2));
    return result.failed.length > 0 ? 1 : 0;
  }
  for (const line of leftoverLines(found)) io.log(line);
  if (!options.clean) {
    if (found.some((entry) => entry.safe))
      io.log('machine: nothing removed; `--clean` removes the safe ones');
    return 0;
  }
  const result = await cleanLeftovers(found, leftoverOptions, io);
  return result.failed.length > 0 ? 1 : 0;
}

function leftoverLines(found: readonly Leftover[]): string[] {
  const total = found.reduce((sum, entry) => sum + entry.bytes, 0);
  const safe = found
    .filter((entry) => entry.safe)
    .reduce((sum, entry) => sum + entry.bytes, 0);
  const shown = found.filter((entry) => entry.bytes >= SMALL_BYTES);
  const small = new Map<string, SmallSum>();
  for (const entry of found) {
    if (entry.bytes >= SMALL_BYTES) continue;
    const key = `${String(entry.safe)} ${entry.kind}`;
    const sum = small.get(key) ?? { ...entry, count: 0, bytes: 0 };
    small.set(key, {
      ...sum,
      count: sum.count + 1,
      bytes: sum.bytes + entry.bytes,
    });
  }
  return [
    `leftovers: ${found.length}, ${formatBytes(total)} (${formatBytes(safe)} safe to clean)`,
    ...shown.map(
      (entry) =>
        `  ${entry.safe ? 'safe  ' : 'review'}  ${formatBytes(entry.bytes).padStart(8)}  ${entry.kind.padEnd(16)}  ${entry.path}  ${entry.reason}`,
    ),
    ...[...small.values()].map(
      (sum) =>
        `  ${sum.safe ? 'safe  ' : 'review'}  ${formatBytes(sum.bytes).padStart(8)}  ${sum.kind.padEnd(16)}  ${sum.count} more under 1 MB each (--json lists them)`,
    ),
  ];
}

function isValue(value: string | undefined): value is string {
  return value !== undefined && value !== '' && !value.startsWith('-');
}

interface MachineArgs {
  readonly json: boolean;
  readonly leftovers: boolean;
  readonly clean: boolean;
  readonly scratch: string | undefined;
}

interface SmallSum {
  readonly safe: boolean;
  readonly kind: string;
  readonly count: number;
  readonly bytes: number;
}

interface LeftoverContext {
  readonly cwd: string;
  readonly env: Env;
  readonly limits: Thresholds;
  readonly disposable: readonly string[];
}
