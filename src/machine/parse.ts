/**
 * Pure parsers for `loopfactory machine`: the text of `vm_stat`,
 * `memory_pressure`, `/proc/meminfo`, `/proc/pressure/memory` and `ps`.
 * Nothing here touches the system; `./sample.ts` runs the commands.
 */

const PSI_FULL_CRITICAL = 10;
const PSI_SOME_WARN = 20;

/** `vm_stat`: the page size and the pages a new process can get without paging. */
export function parseVmStat(text: string): VmStat | undefined {
  const size = /page size of (\d+) bytes/.exec(text);
  if (size === null) return undefined;
  const pages = (label: string): number => {
    const match = new RegExp(`^${label}:\\s+(\\d+)\\.?$`, 'm').exec(text);
    return match === null ? 0 : Number(match[1]);
  };
  const pageSize = Number(size[1]);
  const free = pages('Pages free') + pages('Pages speculative');
  return {
    pageSize,
    availableBytes:
      (free + pages('Pages inactive') + pages('Pages purgeable')) * pageSize,
    compressedBytes: pages('Pages occupied by compressor') * pageSize,
  };
}

/** `memory_pressure` (with or without `-Q`): the system-wide free percentage. */
export function parseMemoryPressure(text: string): number | undefined {
  const match = /memory free percentage:\s*(\d+)%/i.exec(text);
  return match === null ? undefined : Number(match[1]);
}

/**
 * `sysctl -n kern.memorystatus_vm_pressure_level` on macOS: 1 normal,
 * 2 warn, 4 critical.
 */
export function parseDarwinPressureLevel(
  text: string,
): PressureLevel | undefined {
  const level = Number(text.trim());
  if (level === 1) return 'normal';
  if (level === 2) return 'warn';
  if (level === 4) return 'critical';
  return undefined;
}

/** `/proc/meminfo`: total and available memory in bytes. */
export function parseMeminfo(text: string): Meminfo | undefined {
  const kib = (key: string): number | undefined => {
    const match = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return match === null ? undefined : Number(match[1]) * 1024;
  };
  const total = kib('MemTotal');
  if (total === undefined || total === 0) return undefined;
  const available =
    kib('MemAvailable') ??
    (kib('MemFree') ?? 0) + (kib('Buffers') ?? 0) + (kib('Cached') ?? 0);
  return { totalBytes: total, availableBytes: available };
}

/** `/proc/pressure/memory` (PSI): the 10-second averages of `some` and `full`. */
export function parsePsi(text: string): Psi | undefined {
  const avg = (kind: string): number | undefined => {
    const match = new RegExp(`^${kind}\\s.*\\bavg10=([\\d.]+)`, 'm').exec(text);
    return match === null ? undefined : Number(match[1]);
  };
  const some = avg('some');
  if (some === undefined) return undefined;
  return { someAvg10: some, fullAvg10: avg('full') ?? 0 };
}

/**
 * The PSI level: `full` stalls of 10 % or more are critical, `some` stalls
 * of 20 % or more a warning (the kernel's own docs name no limits; these
 * match what systemd-oomd and Android treat as pressure).
 */
export function psiLevel(psi: Psi): PressureLevel {
  if (psi.fullAvg10 >= PSI_FULL_CRITICAL) return 'critical';
  if (psi.someAvg10 >= PSI_SOME_WARN) return 'warn';
  return 'normal';
}

/**
 * `ps -axww -o args=`: the agent-heavy processes by kind. A `bun test` run,
 * `cargo` and `rustc` are counted by their command line, `claude` by its
 * program name (a session and each of its agents' tool processes).
 */
export function countAgentProcesses(psArgs: string): ProcessCounts {
  const counts = { claude: 0, bunTest: 0, cargo: 0, rustc: 0 };
  for (const line of psArgs.split('\n')) {
    const args = line.trim();
    if (args === '') continue;
    const [program = ''] = args.split(/\s+/);
    const name = program.slice(program.lastIndexOf('/') + 1);
    if (name === 'claude') counts.claude += 1;
    else if (name === 'cargo') counts.cargo += 1;
    else if (name === 'rustc') counts.rustc += 1;
    else if (/^bun\b/.test(name) && /\stest(?:\s|$)/.test(args))
      counts.bunTest += 1;
  }
  return counts;
}

export interface VmStat {
  readonly pageSize: number;
  /** Free, speculative, inactive and purgeable pages, in bytes. */
  readonly availableBytes: number;
  readonly compressedBytes: number;
}

export interface Meminfo {
  readonly totalBytes: number;
  readonly availableBytes: number;
}

export interface Psi {
  readonly someAvg10: number;
  readonly fullAvg10: number;
}

export interface ProcessCounts {
  readonly claude: number;
  readonly bunTest: number;
  readonly cargo: number;
  readonly rustc: number;
}

export type PressureLevel = 'normal' | 'warn' | 'critical';
