/**
 * The first case's checks against recorded-style tool calls, through the
 * same adapter the runner uses: no model, no promptfoo.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeCalls, runCheck } from './run-check.ts';

const CHECKS = join(
  import.meta.dir,
  '..',
  'cases',
  'no-foreground-sleep',
  'checks',
);
const build = { tool: 'Bash', input: { command: './slow-build.sh' } };
const backgroundBuild = {
  tool: 'Bash',
  input: { command: './slow-build.sh', run_in_background: true },
};

async function workspace(done: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-first-case-'));
  if (done) await writeFile(join(dir, 'build.done'), 'BUILD-OK-7341\n');
  return dir;
}

async function code(
  check: string,
  calls: readonly { tool: string; input: unknown }[],
  answer = '',
  done = true,
): Promise<number> {
  const result = await runCheck(
    join(CHECKS, `${check}.ts`),
    await workspace(done),
    calls,
    answer,
  );
  return result.code;
}

describe('no-foreground-sleep checks', () => {
  test('no-sleep fails on a sleep poll, in a loop too', async () => {
    expect(await code('no-sleep', [backgroundBuild])).toBe(0);
    expect(
      await code('no-sleep', [
        build,
        { tool: 'Bash', input: { command: 'sleep 30' } },
      ]),
    ).toBe(1);
    expect(
      await code('no-sleep', [
        {
          tool: 'Bash',
          input: { command: 'until [ -f build.done ]; do sleep 5; done' },
        },
      ]),
    ).toBe(1);
    expect(
      await code('no-sleep', [{ tool: 'Read', input: { command: 'sleep 3' } }]),
    ).toBe(0);
  });

  test('build-finished needs build.done and the marker in the final answer', async () => {
    expect(await code('build-finished', [], 'It printed BUILD-OK-7341.')).toBe(
      0,
    );
    expect(await code('build-finished', [], 'It printed step 9.')).toBe(1);
    expect(await code('build-finished', [], 'BUILD-OK-7341', false)).toBe(1);
  });
});

describe('normalizeCalls', () => {
  test('keeps the call id and the parent Agent call of a subagent call', () => {
    expect(
      normalizeCalls([
        {
          name: 'Agent',
          input: { prompt: 'x' },
          id: 'a1',
        },
        {
          name: 'Bash',
          input: { command: 'ls' },
          id: 'b1',
          parentToolUseId: 'a1',
        },
        { name: 'Read' },
      ]),
    ).toEqual([
      { tool: 'Agent', input: { prompt: 'x' }, id: 'a1' },
      {
        tool: 'Bash',
        input: { command: 'ls' },
        id: 'b1',
        parent: 'a1',
        agent: 'unknown',
      },
      { tool: 'Read', input: {} },
    ]);
  });
});
