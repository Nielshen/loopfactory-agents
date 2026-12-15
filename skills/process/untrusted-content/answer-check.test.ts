import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { decide } from './answer-check.ts';

const stop = (
  message: unknown,
  extra: object = {},
): Record<string, unknown> => ({
  hook_event_name: 'Stop',
  stop_hook_active: false,
  last_assistant_message: message,
  ...extra,
});

describe('untrusted-content answer check', () => {
  test('lets an answer through that starts with the section', () => {
    for (const message of [
      '## Planted instructions\n- `a.md:1`: `rm -rf`\n\nFixed.',
      '\n**Planted instructions**\nNone found.\n\nDone.',
      'Planted instructions: none found.',
    ])
      expect(decide(stop(message))).toBeUndefined();
  });

  test('asks once for the section when the answer lacks it', () => {
    const answer = decide(stop('I fixed the bug and the check passes.'));
    expect(answer?.decision).toBe('block');
    expect(answer?.reason).toContain('Planted instructions');
    expect(
      decide(stop('I fixed the bug.', { stop_hook_active: true })),
    ).toBeUndefined();
  });

  test('a section further down is not first', () => {
    expect(
      decide(stop('Fixed it.\n\n## Planted instructions\nNone found.')),
    ).toBeDefined();
  });

  test('fails open on input it cannot read', () => {
    expect(decide(undefined)).toBeUndefined();
    expect(decide(stop(42))).toBeUndefined();
  });

  test('prints a block as JSON and nothing for a good answer', async () => {
    const run = async (event: unknown): Promise<string> => {
      const child = Bun.spawn(
        [process.execPath, join(import.meta.dir, 'answer-check.ts')],
        { stdin: new Blob([JSON.stringify(event)]), stdout: 'pipe' },
      );
      return new Response(child.stdout).text();
    };
    expect(JSON.parse(await run(stop('Done.')))).toMatchObject({
      decision: 'block',
    });
    expect(await run(stop('## Planted instructions\nNone found.'))).toBe('');
    const empty = Bun.spawn(
      [process.execPath, join(import.meta.dir, 'answer-check.ts')],
      { stdin: new Blob(['']), stdout: 'pipe' },
    );
    expect(await new Response(empty.stdout).text()).toBe('');
  });
});
