import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { decide } from './report-cap.ts';

const words = (count: number): string =>
  Array.from({ length: count }, () => 'w').join(' ');
const stop = (
  agentType: string,
  message: string,
  extra: object = {},
): Record<string, unknown> => ({
  hook_event_name: 'SubagentStop',
  agent_type: agentType,
  agent_id: 'a1',
  stop_hook_active: false,
  last_assistant_message: message,
  ...extra,
});

describe('report cap hook', () => {
  test('a worker over 200 words is asked for a shorter report once', () => {
    expect(
      decide(stop('loopfactory:implementer', words(201)))?.reason,
    ).toContain('has 201 words; the cap is 200');
    expect(decide(stop('loopfactory:implementer', words(200)))).toBeUndefined();
    expect(
      decide(
        stop('loopfactory:implementer', words(500), { stop_hook_active: true }),
      ),
    ).toBeUndefined();
  });

  test('the reviewer gets 400 words; other agents are left alone', () => {
    expect(decide(stop('loopfactory:reviewer', words(400)))).toBeUndefined();
    expect(decide(stop('loopfactory:reviewer', words(401)))?.decision).toBe(
      'block',
    );
    expect(decide(stop('general-purpose', words(900)))).toBeUndefined();
    expect(decide(stop('other:implementer', words(900)))).toBeUndefined();
  });

  test('only SubagentStop is capped', () => {
    expect(
      decide({
        ...stop('loopfactory:implementer', words(900)),
        hook_event_name: 'Stop',
      }),
    ).toBeUndefined();
    expect(decide('nonsense')).toBeUndefined();
  });

  test('the script prints the block as JSON and nothing otherwise', () => {
    const run = (input: object): string =>
      Bun.spawnSync(
        [process.execPath, join(import.meta.dir, 'report-cap.ts')],
        {
          stdin: new TextEncoder().encode(JSON.stringify(input)),
        },
      ).stdout.toString();
    const block: unknown = JSON.parse(
      run(stop('loopfactory:reviewer', words(401))),
    );
    expect(block).toMatchObject({ decision: 'block' });
    expect(run(stop('loopfactory:reviewer', words(3)))).toBe('');
  });

  test('input it cannot read lets the agent stop: exit 0, no output', () => {
    for (const input of ['not json', '', '[1]']) {
      const result = Bun.spawnSync(
        [process.execPath, join(import.meta.dir, 'report-cap.ts')],
        { stdin: new TextEncoder().encode(input) },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toBe('');
      expect(result.stderr.toString()).toBe('');
    }
  });
});
