/**
 * The machine verdict of `loopfactory machine` and the plugin's machine
 * guard: `ok`, `throttle` (start at most `safeAgents` more agents) or `stop`
 * (start none, clean up first), from one sample of load, memory and disk
 * against the thresholds of `machine` in `harness.config.ts`
 * (ADR 0015). Pure: `./sample.ts` takes the sample.
 */
import type { PressureLevel, ProcessCounts } from './parse.ts';

const GB = 1e9;

/** The defaults of ADR 0015; `machine` in `harness.config.ts` overrides each. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  throttleLoadPerCore: 1,
  stopLoadPerCore: 2,
  throttleFreeDiskGb: 40,
  stopFreeDiskGb: 20,
  throttleFreeMemoryPercent: 15,
  stopFreeMemoryPercent: 5,
  loadPerAgent: 4,
  maxAgents: 3,
  leftoverHours: 2,
  block: false,
};

const NUMBER_KEYS = [
  'throttleLoadPerCore',
  'stopLoadPerCore',
  'throttleFreeDiskGb',
  'stopFreeDiskGb',
  'throttleFreeMemoryPercent',
  'stopFreeMemoryPercent',
  'loadPerAgent',
  'maxAgents',
  'leftoverHours',
] as const;
/** Settings where a higher value lets more agents start; the rest the other way. */
const HIGHER_IS_LOOSER: ReadonlySet<string> = new Set([
  'throttleLoadPerCore',
  'stopLoadPerCore',
  'maxAgents',
]);

/**
 * The verdict for one sample; each reason names the reading and its limit.
 * On `throttle` the safe count is at most one below `maxAgents`, and 0 when
 * the load headroom to `stop` is less than one agent's load.
 */
export function judgeMachine(sample: Sample, limits: Thresholds): Verdict {
  const stop: string[] = [];
  const throttle: string[] = [];
  const caps: number[] = [];
  const load = sample.load1;
  const stopLoad = limits.stopLoadPerCore * sample.cores;
  const throttleLoad = limits.throttleLoadPerCore * sample.cores;
  if (load > stopLoad)
    stop.push(
      `load ${fixed(load)} above ${fixed(stopLoad)} (${limits.stopLoadPerCore}x ${sample.cores} cores)`,
    );
  else if (load > throttleLoad) {
    throttle.push(
      `load ${fixed(load)} above ${fixed(throttleLoad)} (${limits.throttleLoadPerCore}x ${sample.cores} cores)`,
    );
    caps.push(Math.floor((stopLoad - load) / limits.loadPerAgent));
  }
  const disk = sample.disk;
  if (disk !== undefined) {
    const free = disk.freeBytes / GB;
    if (free < limits.stopFreeDiskGb)
      stop.push(
        `${fixed(free)} GB free on ${disk.path}, under ${limits.stopFreeDiskGb} GB`,
      );
    else if (free < limits.throttleFreeDiskGb) {
      throttle.push(
        `${fixed(free)} GB free on ${disk.path}, under ${limits.throttleFreeDiskGb} GB`,
      );
      caps.push(1);
    }
  }
  const memory = memoryState(sample.memory, limits);
  if (memory.level === 'critical') stop.push(memory.reason);
  else if (memory.level === 'warn') {
    throttle.push(memory.reason);
    caps.push(1);
  }
  if (stop.length > 0)
    return { verdict: 'stop', safeAgents: 0, reasons: [...stop, ...throttle] };
  if (throttle.length > 0)
    return {
      verdict: 'throttle',
      safeAgents: Math.max(0, Math.min(limits.maxAgents - 1, ...caps)),
      reasons: throttle,
    };
  return { verdict: 'ok', safeAgents: limits.maxAgents, reasons: [] };
}

/**
 * The `machine` section of `harness.config.ts` over the defaults; throws on
 * a key of the wrong shape, as `readHarnessConfig` does.
 */
export function parseMachineConfig(value: unknown): Thresholds {
  if (value === undefined) return DEFAULT_THRESHOLDS;
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('harness.config.ts: machine must be an object');
  const record = value as Record<string, unknown>;
  const known = new Set<string>([...NUMBER_KEYS, 'block']);
  const unknown = Object.keys(record).find((key) => !known.has(key));
  if (unknown !== undefined)
    throw new Error(`harness.config.ts: machine.${unknown} is not a setting`);
  const limits: Record<string, number | boolean> = { ...DEFAULT_THRESHOLDS };
  for (const key of NUMBER_KEYS) {
    const given = record[key];
    if (given === undefined) continue;
    if (typeof given !== 'number' || !Number.isFinite(given) || given < 0)
      throw new Error(
        `harness.config.ts: machine.${key} must be a number of 0 or more`,
      );
    limits[key] = given;
  }
  if (record.block !== undefined) {
    if (typeof record.block !== 'boolean')
      throw new Error('harness.config.ts: machine.block must be true or false');
    limits.block = record.block;
  }
  const result = limits as unknown as Thresholds;
  if (!Number.isInteger(result.maxAgents) || result.maxAgents < 1)
    throw new Error(
      'harness.config.ts: machine.maxAgents must be a whole number of 1 or more',
    );
  if (result.loadPerAgent === 0)
    throw new Error('harness.config.ts: machine.loadPerAgent must be above 0');
  return result;
}

/**
 * The settings looser than the defaults, each as `key value (default d)`:
 * higher load limits or `maxAgents`; lower disk and memory limits,
 * `loadPerAgent` or `leftoverHours`. The CLI and the guard name them, so a
 * repo cannot weaken the guard unseen.
 */
export function looserThanDefaults(limits: Thresholds): string[] {
  const looser: string[] = [];
  for (const key of NUMBER_KEYS) {
    const value = limits[key];
    const base = DEFAULT_THRESHOLDS[key];
    const higherIsLooser = HIGHER_IS_LOOSER.has(key);
    if (higherIsLooser ? value > base : value < base)
      looser.push(`${key} ${value} (default ${base})`);
  }
  return looser;
}

/** One line per verdict for a person or a model; empty reasons on `ok`. */
export function verdictLine(verdict: Verdict): string {
  if (verdict.verdict === 'ok')
    return `ok: up to ${verdict.safeAgents} agents at once`;
  if (verdict.verdict === 'throttle' && verdict.safeAgents === 0)
    return `throttle: start no more agents now (${verdict.reasons.join('; ')})`;
  if (verdict.verdict === 'throttle')
    return `throttle: start at most ${verdict.safeAgents} more agent${verdict.safeAgents === 1 ? '' : 's'} (${verdict.reasons.join('; ')})`;
  return `stop: start no new agents, clean up first (${verdict.reasons.join('; ')})`;
}

function memoryState(
  memory: MemorySample | undefined,
  limits: Thresholds,
): { level: PressureLevel; reason: string } {
  if (memory === undefined) return { level: 'normal', reason: '' };
  const free = memory.freePercent;
  if (memory.level === 'critical')
    return { level: 'critical', reason: 'memory pressure critical' };
  if (free !== undefined && free < limits.stopFreeMemoryPercent)
    return {
      level: 'critical',
      reason: `memory ${free}% free, under ${limits.stopFreeMemoryPercent}%`,
    };
  if (memory.level === 'warn')
    return { level: 'warn', reason: 'memory pressure warn' };
  if (free !== undefined && free < limits.throttleFreeMemoryPercent)
    return {
      level: 'warn',
      reason: `memory ${free}% free, under ${limits.throttleFreeMemoryPercent}%`,
    };
  return { level: 'normal', reason: '' };
}

function fixed(value: number): string {
  return value.toFixed(1);
}

export interface Thresholds {
  /** `throttle` when the 1-minute load is above this times the cores. */
  readonly throttleLoadPerCore: number;
  /** `stop` when the 1-minute load is above this times the cores. */
  readonly stopLoadPerCore: number;
  readonly throttleFreeDiskGb: number;
  readonly stopFreeDiskGb: number;
  readonly throttleFreeMemoryPercent: number;
  readonly stopFreeMemoryPercent: number;
  /** The load one more agent adds, which sizes `safeAgents` on `throttle`. */
  readonly loadPerAgent: number;
  /** Agents at once on `ok` (the dispatch cap). */
  readonly maxAgents: number;
  /** A merged worktree or the harness's temp dir idle this long is safe to clean. */
  readonly leftoverHours: number;
  /** The guard denies an `Agent` call on `stop` instead of warning. */
  readonly block: boolean;
}

export interface Sample {
  readonly cores: number;
  /** The 1-minute load average. */
  readonly load1: number;
  readonly load5: number;
  readonly memory: MemorySample | undefined;
  readonly disk: DiskSample | undefined;
  /** Counted only by the full report; undefined in the guard's cheap sample. */
  readonly processes: ProcessCounts | undefined;
}

export interface MemorySample {
  readonly level: PressureLevel | undefined;
  readonly freePercent: number | undefined;
  readonly totalBytes: number;
  readonly availableBytes: number | undefined;
  /** Where the readings came from, for the report. */
  readonly source: string;
}

export interface DiskSample {
  readonly path: string;
  readonly freeBytes: number;
  readonly totalBytes: number;
}

export interface Verdict {
  readonly verdict: 'ok' | 'throttle' | 'stop';
  readonly safeAgents: number;
  readonly reasons: readonly string[];
}
