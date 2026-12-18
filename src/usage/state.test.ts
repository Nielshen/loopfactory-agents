import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { count, readState, recordState, statePath } from './state.ts';
import type { CountEntry, Counts } from './state.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function file(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-usage-state-'));
  made.push(dir);
  return join(dir, 'nested', 'usage.jsonl');
}

describe('statePath', () => {
  test('prefers the own variable, then XDG, then the home directory', () => {
    expect(
      statePath({ LOOPFACTORY_STATE_DIR: '/s', XDG_STATE_HOME: '/x' }),
    ).toBe('/s/usage.jsonl');
    expect(statePath({ XDG_STATE_HOME: '/x', HOME: '/h' })).toBe(
      '/x/loopfactory/usage.jsonl',
    );
    expect(statePath({ HOME: '/h', XDG_STATE_HOME: '' })).toBe(
      '/h/.local/state/loopfactory/usage.jsonl',
    );
  });
});

describe('recordState and readState', () => {
  test('appends only counts above the recorded ones; the largest wins', async () => {
    const path = await file();
    const first: Counts = new Map();
    count(first, '2026-11-20', 'app', 'skill', 'handoff');
    count(first, '2026-11-20', 'app', 'skill', 'handoff');
    count(first, '2026-11-20', 'app', 'agent', 'reviewer');
    await recordState(path, await readState(path), first);

    const later: Counts = new Map();
    count(later, '2026-11-20', 'app', 'skill', 'handoff');
    count(later, '2026-11-20', 'app', 'agent', 'reviewer');
    count(later, '2026-11-20', 'app', 'agent', 'reviewer');
    const merged = await recordState(path, await readState(path), later);

    const lines = (await readFile(path, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(3);
    const byItem = new Map(
      [...merged.counts.values()].map((entry) => [entry.item, entry.count]),
    );
    expect(byItem).toEqual(
      new Map([
        ['handoff', 2],
        ['reviewer', 2],
      ]),
    );
    expect(await readState(path)).toEqual(merged);
  });

  test('never counts a closed day again, under any repo', async () => {
    const path = await file();
    const first: Counts = new Map();
    count(first, '2026-11-20', 'app', 'skill', 'handoff');
    await recordState(path, await readState(path), first, ['2026-11-20']);

    const later: Counts = new Map();
    count(later, '2026-11-20', '(no repo)', 'skill', 'handoff');
    count(later, '2026-11-20', 'app', 'skill', 'handoff');
    count(later, '2026-11-20', 'app', 'skill', 'handoff');
    count(later, '2026-11-21', '(no repo)', 'skill', 'handoff');
    const merged = await recordState(path, await readState(path), later, [
      '2026-11-20',
      '2026-11-21',
    ]);

    expect(
      [...merged.counts.values()].map((entry) => [
        entry.day,
        entry.repo,
        entry.count,
      ]),
    ).toEqual([
      ['2026-11-20', 'app', 1],
      ['2026-11-21', '(no repo)', 1],
    ]);
    expect(merged.closed).toEqual(new Set(['2026-11-20', '2026-11-21']));
    expect(await readState(path)).toEqual(merged);
    const text = await readFile(path, 'utf8');
    expect(text.match(/"closed"/g)).toHaveLength(2);
  });

  test('skips lines that are neither count entries nor closed days', async () => {
    const path = await file();
    const good: CountEntry = {
      day: '2026-11-20',
      repo: 'app',
      kind: 'cli',
      item: 'check',
      count: 3,
    };
    await recordState(path, await readState(path), new Map(), ['2026-11-01']);
    await writeFile(
      path,
      [
        await readFile(path, 'utf8'),
        JSON.stringify(good),
        '{broken',
        JSON.stringify({ ...good, kind: 'other' }),
        JSON.stringify({ ...good, count: 1.5 }),
        JSON.stringify({ ...good, day: 'yesterday' }),
        JSON.stringify({ closed: 'soon' }),
        '',
      ].join('\n'),
    );
    const state = await readState(path);
    expect([...state.counts.values()]).toEqual([good]);
    expect(state.closed).toEqual(new Set(['2026-11-01']));
  });

  test('reads an absent file as empty and writes nothing for no news', async () => {
    const path = await file();
    const empty = await readState(path);
    expect(empty).toEqual({ counts: new Map(), closed: new Set() });
    await recordState(path, empty, new Map());
    expect(await Bun.file(path).exists()).toBe(false);
  });
});
