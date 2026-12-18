import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_THRESHOLDS } from '../../src/machine/verdict.ts';
import type { Sample, Verdict } from '../../src/machine/verdict.ts';
import { decide, guard, repoLimits } from './machine-guard.ts';
import type { Probes } from './machine-guard.ts';

const AGENT = { hook_event_name: 'PreToolUse', tool_name: 'Agent', cwd: '/w' };
const START = { hook_event_name: 'SessionStart', cwd: '/w' };
const OK: Verdict = { verdict: 'ok', safeAgents: 3, reasons: [] };
const THROTTLE: Verdict = {
  verdict: 'throttle',
  safeAgents: 1,
  reasons: ['load 12.0 above 10.0 (1x 10 cores)'],
};
const STOP: Verdict = {
  verdict: 'stop',
  safeAgents: 0,
  reasons: ['load 60.0 above 20.0 (2x 10 cores)'],
};
const BUSY: Sample = {
  cores: 10,
  load1: 60,
  load5: 100,
  memory: undefined,
  disk: undefined,
  processes: undefined,
};

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('decide', () => {
  test('silent on ok and on events it does not handle', () => {
    expect(decide(AGENT, OK, DEFAULT_THRESHOLDS)).toBeUndefined();
    expect(
      decide({ ...AGENT, tool_name: 'Bash' }, STOP, DEFAULT_THRESHOLDS),
    ).toBeUndefined();
    expect(
      decide({ hook_event_name: 'Stop' }, STOP, DEFAULT_THRESHOLDS),
    ).toBeUndefined();
    expect(decide(undefined, STOP, DEFAULT_THRESHOLDS)).toBeUndefined();
  });

  test('throttle with none safe: start no more agents now', () => {
    const text = JSON.stringify(
      decide(AGENT, { ...THROTTLE, safeAgents: 0 }, DEFAULT_THRESHOLDS),
    );
    expect(text).toContain('Start no more agents now');
  });

  test('throttle: context with the number of agents safe to start', () => {
    const answer = decide(AGENT, THROTTLE, DEFAULT_THRESHOLDS);
    expect(answer?.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    const text = JSON.stringify(answer);
    expect(text).toContain('Start at most 1 more agent now');
    expect(text).toContain('additionalContext');
    expect(text).not.toContain('permissionDecision');
  });

  test('stop: a strong warning at session start and before an Agent call, no block by default', () => {
    for (const event of [AGENT, START, { ...AGENT, tool_name: 'Task' }]) {
      const text = JSON.stringify(decide(event, STOP, DEFAULT_THRESHOLDS));
      expect(text).toContain('Do not start new agents now');
      expect(text).toContain('--clean');
      expect(text).not.toContain('deny');
    }
  });

  test('stop with block: true denies the Agent call, still only warns at session start', () => {
    const limits = { ...DEFAULT_THRESHOLDS, block: true };
    expect(decide(AGENT, STOP, limits)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
    expect(JSON.stringify(decide(START, STOP, limits))).not.toContain('deny');
    expect(JSON.stringify(decide(AGENT, THROTTLE, limits))).not.toContain(
      'deny',
    );
  });
});

describe('fail open', () => {
  const probes = (overrides: Partial<Probes>): Probes => ({
    env: {},
    limits: async () => DEFAULT_THRESHOLDS,
    sample: async () => BUSY,
    ...overrides,
  });

  test('a working sample on stop answers', async () => {
    expect(JSON.stringify(await guard(AGENT, probes({})))).toContain('STOP');
  });

  test('LOOPFACTORY_MACHINE_GUARD=off silences it without sampling', async () => {
    let sampled = false;
    const answer = await guard(
      AGENT,
      probes({
        env: { LOOPFACTORY_MACHINE_GUARD: 'off' },
        sample: async () => {
          sampled = true;
          return BUSY;
        },
      }),
    );
    expect(answer).toBeUndefined();
    expect(sampled).toBe(false);
  });

  test('off: a notice the user sees at session start, none in evals or before an Agent call', async () => {
    const off = { LOOPFACTORY_MACHINE_GUARD: 'off' };
    expect(await guard(START, probes({ env: off }))).toEqual({
      systemMessage: expect.stringContaining('Machine guard is off') as string,
    });
    expect(
      await guard(START, probes({ env: { ...off, LOOPFACTORY_EVAL: '1' } })),
    ).toBeUndefined();
    expect(
      await guard(START, probes({ env: { ...off, LOOPFACTORY_EVAL: '0' } })),
    ).toEqual({
      systemMessage: expect.stringContaining('Machine guard is off') as string,
    });
    expect(await guard(AGENT, probes({ env: off }))).toBeUndefined();
  });

  test('settings looser than the defaults are named at session start', async () => {
    const loose = probes({
      limits: async () => ({ ...DEFAULT_THRESHOLDS, stopLoadPerCore: 3 }),
    });
    const start = await guard(START, loose);
    expect(start?.systemMessage).toContain('stopLoadPerCore 3 (default 2)');
    expect(JSON.stringify(start)).toContain('additionalContext');
    expect((await guard(AGENT, loose))?.systemMessage).toBeUndefined();
  });

  test('the looser-settings notice survives a sample that misses the deadline', async () => {
    const slow = probes({
      limits: async () => ({ ...DEFAULT_THRESHOLDS, maxAgents: 5 }),
      sample: async () => {
        await Bun.sleep(200);
        return BUSY;
      },
    });
    expect(await guard(START, slow, 20)).toEqual({
      systemMessage: expect.stringContaining(
        'maxAgents 5 (default 3)',
      ) as string,
    });
  });

  test('a failing sample or config means silence', async () => {
    expect(
      await guard(
        AGENT,
        probes({
          sample: async () => {
            throw new Error('ps failed');
          },
        }),
      ),
    ).toBeUndefined();
    expect(
      await guard(
        AGENT,
        probes({
          limits: async () => {
            throw new Error('unreadable');
          },
        }),
      ),
    ).toBeUndefined();
  });

  test('a sample slower than the deadline means silence', async () => {
    const started = Date.now();
    const answer = await guard(
      AGENT,
      probes({ sample: () => Bun.sleep(2000).then(() => BUSY) }),
      50,
    );
    expect(answer).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test('unknown input means silence without sampling', async () => {
    let sampled = false;
    const answer = await guard(
      'not an event',
      probes({
        sample: async () => {
          sampled = true;
          return BUSY;
        },
      }),
    );
    expect(answer).toBeUndefined();
    expect(sampled).toBe(false);
  });

  test('the hook process exits 0 with no output on input it cannot read', async () => {
    for (const input of ['', 'not json', '{"hook_event_name":"Stop"}']) {
      const child = Bun.spawn(
        [process.execPath, join(import.meta.dir, 'machine-guard.ts')],
        {
          stdin: new TextEncoder().encode(input),
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      expect(await child.exited).toBe(0);
      expect(await new Response(child.stdout).text()).toBe('');
    }
  });
});

describe('repoLimits', () => {
  test('reads plain pairs of machine in harness.config.ts as text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-machine-guard-'));
    made.push(root);
    await writeFile(
      join(root, 'harness.config.ts'),
      `export default {\n  check: { testShards: 2 },\n  machine: {\n    // stopFreeDiskGb: 99,\n    stopFreeDiskGb: 10,\n    block: true,\n  },\n};\n`,
    );
    expect(await repoLimits(root)).toEqual({
      ...DEFAULT_THRESHOLDS,
      stopFreeDiskGb: 10,
      block: true,
    });
  });

  test('only the top-level section counts; comments, strings and nested keys do not', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-machine-guard-'));
    made.push(root);
    await writeFile(
      join(root, 'harness.config.ts'),
      [
        '/* machine: { block: true } */',
        'export default {',
        "  note: 'machine: { stopFreeDiskGb: 1 }',",
        '  other: { machine: { block: true } },',
        '  machine: { maxAgents: 2 },',
        '};',
      ].join('\n'),
    );
    expect(await repoLimits(root)).toEqual({
      ...DEFAULT_THRESHOLDS,
      maxAgents: 2,
    });
  });

  test('a computed value or a nested object gives the defaults', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-machine-guard-'));
    made.push(root);
    for (const section of [
      'machine: { stopFreeDiskGb: 10, block: isCi }',
      'machine: { stopFreeDiskGb: 10, extra: { a: 1 } }',
      'machine: { ...shared, block: true }',
    ]) {
      await writeFile(
        join(root, 'harness.config.ts'),
        `export default { ${section} };\n`,
      );
      expect(await repoLimits(root)).toEqual(DEFAULT_THRESHOLDS);
    }
  });

  test('defaults when the file, the section or a value cannot be read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-machine-guard-'));
    made.push(root);
    expect(await repoLimits(root)).toEqual(DEFAULT_THRESHOLDS);
    await writeFile(
      join(root, 'harness.config.ts'),
      'export default { machine: { unknownKey: 3 } };\n',
    );
    expect(await repoLimits(root)).toEqual(DEFAULT_THRESHOLDS);
  });
});
