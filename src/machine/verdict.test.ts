import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_THRESHOLDS,
  judgeMachine,
  looserThanDefaults,
  parseMachineConfig,
  verdictLine,
} from './verdict.ts';
import type { Sample } from './verdict.ts';

const GB = 1e9;
const CALM: Sample = {
  cores: 10,
  load1: 6,
  load5: 6,
  memory: {
    level: 'normal',
    freePercent: 60,
    totalBytes: 32 * GB,
    availableBytes: 20 * GB,
    source: 'test',
  },
  disk: { path: '/work', freeBytes: 200 * GB, totalBytes: 1000 * GB },
  processes: undefined,
};

describe('judgeMachine', () => {
  test('ok below every threshold: the full cap of agents', () => {
    expect(judgeMachine(CALM, DEFAULT_THRESHOLDS)).toEqual({
      verdict: 'ok',
      safeAgents: 3,
      reasons: [],
    });
  });

  test('stop when load is above 2x the cores, disk under 20 GB or memory critical', () => {
    const overloaded = judgeMachine(
      { ...CALM, load1: 120 },
      DEFAULT_THRESHOLDS,
    );
    expect(overloaded.verdict).toBe('stop');
    expect(overloaded.safeAgents).toBe(0);
    expect(overloaded.reasons[0]).toContain('load 120.0 above 20.0');
    const full = judgeMachine(
      { ...CALM, disk: { path: '/work', freeBytes: 19 * GB, totalBytes: GB } },
      DEFAULT_THRESHOLDS,
    );
    expect(full.verdict).toBe('stop');
    expect(full.reasons[0]).toContain('19.0 GB free on /work');
    const pressure = judgeMachine(
      { ...CALM, memory: { ...memory(), level: 'critical' } },
      DEFAULT_THRESHOLDS,
    );
    expect(pressure).toEqual({
      verdict: 'stop',
      safeAgents: 0,
      reasons: ['memory pressure critical'],
    });
    const scarce = judgeMachine(
      { ...CALM, memory: { ...memory(), freePercent: 3 } },
      DEFAULT_THRESHOLDS,
    );
    expect(scarce.verdict).toBe('stop');
  });

  test('throttle sizes the safe count by load headroom: at most one below the cap, 0 when one agent would reach stop', () => {
    const at = (load1: number): number =>
      judgeMachine({ ...CALM, load1 }, DEFAULT_THRESHOLDS).safeAgents;
    expect(
      judgeMachine({ ...CALM, load1: 11 }, DEFAULT_THRESHOLDS).verdict,
    ).toBe('throttle');
    expect(at(11)).toBe(2);
    expect(at(13)).toBe(1);
    expect(at(16.5)).toBe(0);
    expect(at(19.9)).toBe(0);
    expect(
      judgeMachine(
        { ...CALM, load1: 11 },
        { ...DEFAULT_THRESHOLDS, maxAgents: 1 },
      ).safeAgents,
    ).toBe(0);
  });

  test('throttle to one agent when disk is under 40 GB or memory warns', () => {
    const disk = judgeMachine(
      { ...CALM, disk: { path: '/w', freeBytes: 30 * GB, totalBytes: GB } },
      DEFAULT_THRESHOLDS,
    );
    expect(disk).toMatchObject({ verdict: 'throttle', safeAgents: 1 });
    const warn = judgeMachine(
      { ...CALM, memory: { ...memory(), level: 'warn' } },
      DEFAULT_THRESHOLDS,
    );
    expect(warn).toMatchObject({ verdict: 'throttle', safeAgents: 1 });
    const low = judgeMachine(
      { ...CALM, memory: { ...memory(), freePercent: 10 } },
      DEFAULT_THRESHOLDS,
    );
    expect(low).toMatchObject({ verdict: 'throttle', safeAgents: 1 });
  });

  test('stop wins over throttle and keeps both reasons', () => {
    const both = judgeMachine(
      {
        ...CALM,
        load1: 40,
        disk: { path: '/w', freeBytes: 30 * GB, totalBytes: GB },
      },
      DEFAULT_THRESHOLDS,
    );
    expect(both.verdict).toBe('stop');
    expect(both.reasons).toHaveLength(2);
  });

  test('a missing reading counts as no problem', () => {
    expect(
      judgeMachine(
        { ...CALM, memory: undefined, disk: undefined },
        DEFAULT_THRESHOLDS,
      ).verdict,
    ).toBe('ok');
  });

  test('the thresholds come from the config', () => {
    const strict = parseMachineConfig({
      throttleLoadPerCore: 0.25,
      maxAgents: 2,
    });
    expect(judgeMachine(CALM, strict)).toMatchObject({
      verdict: 'throttle',
      safeAgents: 1,
    });
  });
});

describe('parseMachineConfig', () => {
  test('defaults without a section, overrides per key', () => {
    expect(parseMachineConfig(undefined)).toEqual(DEFAULT_THRESHOLDS);
    expect(parseMachineConfig({ stopFreeDiskGb: 10, block: true })).toEqual({
      ...DEFAULT_THRESHOLDS,
      stopFreeDiskGb: 10,
      block: true,
    });
  });

  test('rejects unknown keys and values of the wrong shape', () => {
    expect(() => parseMachineConfig([])).toThrow('must be an object');
    expect(() => parseMachineConfig({ stopLoad: 2 })).toThrow(
      'machine.stopLoad is not a setting',
    );
    expect(() => parseMachineConfig({ stopFreeDiskGb: '20' })).toThrow(
      'a number of 0 or more',
    );
    expect(() => parseMachineConfig({ maxAgents: 1.5 })).toThrow(
      'whole number',
    );
    expect(() => parseMachineConfig({ loadPerAgent: 0 })).toThrow('above 0');
    expect(() => parseMachineConfig({ block: 'yes' })).toThrow('true or false');
  });
});

test('looserThanDefaults names each setting that lets more agents start or cleans sooner', () => {
  expect(looserThanDefaults(DEFAULT_THRESHOLDS)).toEqual([]);
  expect(
    looserThanDefaults({
      ...DEFAULT_THRESHOLDS,
      stopLoadPerCore: 3,
      stopFreeDiskGb: 5,
      maxAgents: 2,
      leftoverHours: 1,
    }),
  ).toEqual([
    'stopLoadPerCore 3 (default 2)',
    'stopFreeDiskGb 5 (default 20)',
    'leftoverHours 1 (default 2)',
  ]);
});

test('verdictLine names the count and the reasons', () => {
  expect(verdictLine({ verdict: 'ok', safeAgents: 3, reasons: [] })).toBe(
    'ok: up to 3 agents at once',
  );
  expect(
    verdictLine({ verdict: 'throttle', safeAgents: 1, reasons: ['load'] }),
  ).toBe('throttle: start at most 1 more agent (load)');
  expect(
    verdictLine({ verdict: 'throttle', safeAgents: 0, reasons: ['load'] }),
  ).toBe('throttle: start no more agents now (load)');
  expect(
    verdictLine({ verdict: 'stop', safeAgents: 0, reasons: ['disk'] }),
  ).toBe('stop: start no new agents, clean up first (disk)');
});

function memory(): NonNullable<Sample['memory']> {
  if (CALM.memory === undefined) throw new Error('fixture without memory');
  return CALM.memory;
}
