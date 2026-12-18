import { afterAll, describe, expect, test } from 'bun:test';
import {
  machine,
  machineNotices,
  parseMachineArgs,
  report,
} from './machine.ts';
import { DEFAULT_THRESHOLDS } from './machine/verdict.ts';
import type { Sample } from './machine/verdict.ts';
import { capture, fixtureRepo, removeFixtures } from './quality/test-repo.ts';

const SLOW = 30_000;
const SAMPLE: Sample = {
  cores: 10,
  load1: 20,
  load5: 18,
  memory: {
    level: 'normal',
    freePercent: 60,
    totalBytes: 32e9,
    availableBytes: 20e9,
    source: 'sysctl, memory_pressure, vm_stat',
  },
  disk: { path: '/work', freeBytes: 85e9, totalBytes: 1000e9 },
  processes: { claude: 6, bunTest: 2, cargo: 0, rustc: 0 },
};

afterAll(removeFixtures);

describe('parseMachineArgs', () => {
  test('the flags, and --clean or --scratch only with --leftovers', () => {
    expect(parseMachineArgs([])).toEqual({
      json: false,
      leftovers: false,
      clean: false,
      scratch: undefined,
    });
    expect(
      parseMachineArgs(['--leftovers', '--clean', '--scratch', '/s', '--json']),
    ).toEqual({ json: true, leftovers: true, clean: true, scratch: '/s' });
    expect(parseMachineArgs(['--clean'])).toBeUndefined();
    expect(parseMachineArgs(['--scratch', '/s'])).toBeUndefined();
    expect(parseMachineArgs(['--leftovers', '--scratch'])).toBeUndefined();
    expect(parseMachineArgs(['--force'])).toBeUndefined();
  });
});

test('the report starts with the verdict and names every reading', () => {
  const lines = report(
    SAMPLE,
    { verdict: 'throttle', safeAgents: 1, reasons: ['load 20.0 above 10.0'] },
    DEFAULT_THRESHOLDS,
  );
  expect(lines[0]).toBe(
    'machine: throttle: start at most 1 more agent (load 20.0 above 10.0)',
  );
  const text = lines.join('\n');
  expect(text).toContain('load 20.0 (5 min 18.0) on 10 cores');
  expect(text).toContain('pressure normal, 60% free of 32 GB');
  expect(text).toContain('85.0 GB free on /work');
  expect(text).toContain('claude 6, bun test 2, cargo 0, rustc 0');
  expect(text).toContain('--leftovers');
});

test('notices name the off switch and looser settings', () => {
  expect(machineNotices(DEFAULT_THRESHOLDS, {})).toEqual([]);
  const notices = machineNotices(
    { ...DEFAULT_THRESHOLDS, throttleFreeDiskGb: 10 },
    { LOOPFACTORY_MACHINE_GUARD: 'off' },
  );
  expect(notices).toHaveLength(2);
  expect(notices[0]).toContain('LOOPFACTORY_MACHINE_GUARD=off');
  expect(notices[1]).toContain('throttleFreeDiskGb 10 (default 40)');
});

test(
  'a machine section of the wrong shape is a usage error',
  async () => {
    const repo = await fixtureRepo('lf-machine-verb-', {
      'harness.config.ts': 'export default { machine: { maxAgents: 0 } };\n',
    });
    const out = capture();
    expect(await machine([], out.io, repo.root, repo.env)).toBe(2);
    expect(out.err.join('\n')).toContain('machine.maxAgents');
    expect(await machine(['--bogus'], out.io, repo.root, repo.env)).toBe(2);
  },
  SLOW,
);
