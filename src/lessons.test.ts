import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecResult } from './check/shared.ts';
import { lessons, resolveRef } from './lessons.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function capture(): {
  io: { log: (line: string) => void; error: (line: string) => void };
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { log: (line) => out.push(line), error: (line) => err.push(line) },
    out,
    err,
  };
}

const handoff = (line: string): string =>
  `## Summary\n\nx\n\n<!-- handoff:start -->\n## Handoff\n\nFriction: none\n${line}\n<!-- handoff:end -->\n`;

/** A fake `gh`: the repo, two merged pull requests, and the states of the rule pull requests. */
function fakeGh(states: Record<string, string>, calls: string[][]) {
  return async (args: readonly string[]): Promise<ExecResult> => {
    calls.push([...args]);
    const reply = (value: unknown): ExecResult => ({
      code: 0,
      stdout: JSON.stringify(value),
      stderr: '',
    });
    if (args[0] === 'repo') return reply({ nameWithOwner: 'acme/app' });
    if (args[0] === 'pr' && args[1] === 'list')
      return reply([
        { number: 5, body: handoff('Lesson: copies drift → rule: kit#31') },
        { number: 6, body: handoff('Lesson: none') },
        { number: 7, body: handoff('Lesson: y → rule: #4 and `copies`') },
      ]);
    const key = `${args[4] ?? ''}#${args[2] ?? ''}`;
    const state = states[key];
    return state === undefined
      ? { code: 1, stdout: '', stderr: 'no pull requests found' }
      : reply({ state });
  };
}

describe('lessons --open', () => {
  test('lists the rule pull requests of lesson files and merged handoffs that are not merged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-lessons-open-'));
    made.push(root);
    await mkdir(join(root, 'docs/lessons'), { recursive: true });
    await writeFile(
      join(root, 'docs/lessons/a.md'),
      '---\ntype: Lesson\nkind: process\nscope: generic\nenforced_by:\n  - other/tool#9\n  - kit#31\n---\n\n# Merges collide\n',
    );
    const calls: string[][] = [];
    const run = capture();
    const gh = fakeGh(
      {
        'other/tool#9': 'OPEN',
        'acme/kit#31': 'MERGED',
        'acme/app#4': 'CLOSED',
      },
      calls,
    );
    expect(await lessons(['--open', '--limit', '20'], run.io, root, gh)).toBe(
      0,
    );
    expect(run.out).toEqual([
      'OPEN  other/tool#9  Merges collide  (docs/lessons/a.md)',
      'CLOSED  acme/app#4  y  (#7)',
      "MERGED  acme/kit#31  Merges collide  (docs/lessons/a.md): replace it with the rule's path",
      "2 of 4 lessons wait for their rule's pull request",
      "read docs/lessons/ and the handoffs of the last 3 merged pull requests (--limit 20); an older handoff's lesson belongs in docs/lessons/",
    ]);
    expect(
      calls.filter((args) => args[0] === 'pr' && args[1] === 'view'),
    ).toHaveLength(3);
    expect(calls.find((args) => args[1] === 'list')).toContain('20');
  });

  test('a usage error and a failing gh', async () => {
    const run = capture();
    expect(await lessons([], run.io, '.', fakeGh({}, []))).toBe(2);
    expect(
      await lessons(['--open', '--limit', '0'], run.io, '.', fakeGh({}, [])),
    ).toBe(2);
    const failing = capture();
    const gh = async (): Promise<ExecResult> => ({
      code: 1,
      stdout: '',
      stderr: 'not logged in',
    });
    expect(await lessons(['--open'], failing.io, '.', gh)).toBe(1);
    expect(failing.err).toEqual(['lessons: gh repo view: not logged in']);
    const limited = capture();
    const rateLimited = fakeGh({}, []);
    const gh403 = async (args: readonly string[]): Promise<ExecResult> =>
      args[0] === 'pr' && args[1] === 'view'
        ? { code: 1, stdout: '', stderr: 'API rate limit exceeded' }
        : rateLimited(args);
    expect(await lessons(['--open'], limited.io, '.', gh403)).toBe(1);
    expect(limited.err[0]).toStartWith(
      'lessons: gh pr view acme/kit#31: API rate limit exceeded',
    );
  });

  test('resolves each reference form against the current repo', () => {
    expect(resolveRef('#4', 'acme/app')).toEqual({
      repo: 'acme/app',
      number: 4,
    });
    expect(resolveRef('kit#31', 'acme/app')).toEqual({
      repo: 'acme/kit',
      number: 31,
    });
    expect(resolveRef('o/r#2', 'acme/app')).toEqual({ repo: 'o/r', number: 2 });
    expect(resolveRef('https://github.com/o/r/pull/3', 'acme/app')).toEqual({
      repo: 'o/r',
      number: 3,
    });
    expect(resolveRef('src/a.ts', 'acme/app')).toBeUndefined();
  });
});
