import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  countAgentProcesses,
  parseDarwinPressureLevel,
  parseMeminfo,
  parseMemoryPressure,
  parsePsi,
  parseVmStat,
  psiLevel,
} from './parse.ts';

const fixture = (name: string): Promise<string> =>
  Bun.file(join(import.meta.dir, 'fixtures', name)).text();

describe('macOS memory', () => {
  test('vm_stat: available is free, speculative, inactive and purgeable pages', async () => {
    const page = 16_384;
    expect(parseVmStat(await fixture('vm_stat.txt'))).toEqual({
      pageSize: page,
      availableBytes: (221_701 + 1929 + 602_060 + 7558) * page,
      compressedBytes: 694_425 * page,
    });
  });

  test('vm_stat: text without a page size is no reading', () => {
    expect(parseVmStat('')).toBeUndefined();
    expect(parseVmStat('Pages free: 12.')).toBeUndefined();
  });

  test('memory_pressure: the free percentage, with and without -Q', async () => {
    expect(parseMemoryPressure(await fixture('memory_pressure.txt'))).toBe(59);
    expect(
      parseMemoryPressure('System-wide memory free percentage: 7%\n'),
    ).toBe(7);
    expect(parseMemoryPressure('no such line')).toBeUndefined();
  });

  test('the sysctl pressure level: 1 normal, 2 warn, 4 critical', () => {
    expect(parseDarwinPressureLevel('1\n')).toBe('normal');
    expect(parseDarwinPressureLevel('2\n')).toBe('warn');
    expect(parseDarwinPressureLevel('4\n')).toBe('critical');
    expect(parseDarwinPressureLevel('')).toBeUndefined();
    expect(parseDarwinPressureLevel('3')).toBeUndefined();
  });
});

describe('Linux memory', () => {
  test('/proc/meminfo: total and MemAvailable in bytes', async () => {
    expect(parseMeminfo(await fixture('meminfo.txt'))).toEqual({
      totalBytes: 16_303_420 * 1024,
      availableBytes: 4_891_204 * 1024,
    });
  });

  test('/proc/meminfo without MemAvailable: free, buffers and cache', () => {
    const old =
      'MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 250 kB\n';
    expect(parseMeminfo(old)).toEqual({
      totalBytes: 1000 * 1024,
      availableBytes: 400 * 1024,
    });
    expect(parseMeminfo('')).toBeUndefined();
  });

  test('PSI: the 10-second averages and their level', async () => {
    const psi = parsePsi(await fixture('psi.txt'));
    expect(psi).toEqual({ someAvg10: 23.51, fullAvg10: 2.1 });
    expect(psi === undefined ? undefined : psiLevel(psi)).toBe('warn');
    expect(psiLevel({ someAvg10: 30, fullAvg10: 12 })).toBe('critical');
    expect(psiLevel({ someAvg10: 5, fullAvg10: 0 })).toBe('normal');
    expect(parsePsi('')).toBeUndefined();
  });
});

describe('processes', () => {
  test('counts claude, bun test, cargo and rustc by their command line', async () => {
    expect(countAgentProcesses(await fixture('ps.txt'))).toEqual({
      claude: 2,
      bunTest: 2,
      cargo: 1,
      rustc: 1,
    });
  });
});
