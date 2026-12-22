/**
 * One live sample of the machine for `loopfactory machine` and the machine
 * guard: load and cores from the OS, free disk of the working volume
 * (`statfs`), memory from `sysctl` and `memory_pressure` (plus `vm_stat` in
 * the full report) on macOS or `/proc/meminfo` and PSI on Linux, and with
 * `processes` the agent-heavy processes from `ps`. No network; each command
 * has a short time limit and a reading it cannot take is left out.
 */
import { statfsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism, loadavg, platform, totalmem } from 'node:os';
import { withoutToken } from '../check/shared.ts';
import {
  countAgentProcesses,
  parseDarwinPressureLevel,
  parseMeminfo,
  parseMemoryPressure,
  parsePsi,
  parseVmStat,
  psiLevel,
} from './parse.ts';
import type { DiskSample, MemorySample, Sample } from './verdict.ts';

const COMMAND_TIMEOUT_MS = 400;

export async function takeSample(options: SampleOptions): Promise<Sample> {
  const [load1 = 0, load5 = 0] = loadavg();
  const memory = memorySample(options.detail).catch(() => undefined);
  const processes = options.detail
    ? run(['ps', '-axww', '-o', 'args='])
    : undefined;
  return {
    cores: availableParallelism(),
    load1,
    load5,
    memory: await memory,
    disk: diskSample(options.cwd),
    processes:
      processes === undefined
        ? undefined
        : countAgentProcesses((await processes) ?? ''),
  };
}

function diskSample(path: string): DiskSample | undefined {
  try {
    const stats = statfsSync(path);
    return {
      path,
      freeBytes: stats.bavail * stats.bsize,
      totalBytes: stats.blocks * stats.bsize,
    };
  } catch {
    return undefined;
  }
}

async function memorySample(
  detail: boolean,
): Promise<MemorySample | undefined> {
  if (platform() === 'darwin') return darwinMemory(detail);
  if (platform() === 'linux') return linuxMemory();
  return undefined;
}

async function darwinMemory(detail: boolean): Promise<MemorySample> {
  const [level, pressure, vmStat] = await Promise.all([
    run(['sysctl', '-n', 'kern.memorystatus_vm_pressure_level']),
    run(['memory_pressure', '-Q']),
    detail ? run(['vm_stat']) : Promise.resolve(undefined),
  ]);
  return {
    level: parseDarwinPressureLevel(level ?? ''),
    freePercent: parseMemoryPressure(pressure ?? ''),
    totalBytes: totalmem(),
    availableBytes: parseVmStat(vmStat ?? '')?.availableBytes,
    source: detail
      ? 'sysctl, memory_pressure, vm_stat'
      : 'sysctl, memory_pressure',
  };
}

async function linuxMemory(): Promise<MemorySample | undefined> {
  const info = parseMeminfo(
    await readFile('/proc/meminfo', 'utf8').catch(() => ''),
  );
  if (info === undefined) return undefined;
  const psi = parsePsi(
    await readFile('/proc/pressure/memory', 'utf8').catch(() => ''),
  );
  return {
    level: psi === undefined ? undefined : psiLevel(psi),
    freePercent: Math.round((info.availableBytes / info.totalBytes) * 100),
    totalBytes: info.totalBytes,
    availableBytes: info.availableBytes,
    source: psi === undefined ? '/proc/meminfo' : '/proc/meminfo, PSI',
  };
}

/** A command's output, undefined when it failed or ran over its time limit. */
async function run(command: readonly string[]): Promise<string | undefined> {
  try {
    const child = Bun.spawn([...command], {
      env: withoutToken(process.env),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: COMMAND_TIMEOUT_MS,
    });
    const [code, text] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
    ]);
    return code === 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

export interface SampleOptions {
  /** The working volume's free disk is read here. */
  readonly cwd: string;
  /** The full report: `vm_stat` and the process counts too. */
  readonly detail: boolean;
}
