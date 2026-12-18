import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './check/shared.ts';
import { parseUnslopArgs, unslop, useCounts } from './unslop.ts';
import { count } from './usage/state.ts';
import type { Counts } from './usage/state.ts';

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

/** A synthetic owner correction; never real transcript text. */
function correction(session: string, day: string): string {
  return JSON.stringify({
    type: 'user',
    sessionId: session,
    cwd: '/work/app',
    timestamp: `${day}T10:00:00Z`,
    uuid: `${session}-u`,
    origin: { kind: 'human' },
    message: {
      content: `As I said, never push to the main branch (${session}, secret-otter-42).`,
    },
  });
}

describe('useCounts', () => {
  test('counts the uses of every plugin of the marketplace, and nothing else', () => {
    const counts: Counts = new Map();
    count(counts, '2026-12-10', 'app', 'skill', 'loopfactory:plan');
    count(counts, '2026-12-10', 'app', 'skill', 'loopfactory-startup:offer');
    count(counts, '2026-12-11', 'app', 'agent', 'loopfactory-startup:analyst');
    count(counts, '2026-12-11', 'app', 'skill', 'other:plan');
    count(counts, '2026-11-01', 'app', 'skill', 'loopfactory:plan');
    const { uses } = useCounts(counts, '2026-12-01', [
      'loopfactory',
      'loopfactory-startup',
    ]);
    expect(Object.fromEntries(uses)).toEqual({
      'skill:plan': 1,
      'skill:offer': 1,
      'agent:analyst': 1,
    });
  });
});

describe('parseUnslopArgs', () => {
  test('reads the window, the repo, the projects and the model', () => {
    expect(
      parseUnslopArgs(['--days', '7', '--model', 'next', '--dry-run']),
    ).toEqual({ days: 7, runs: 3, dryRun: true, model: 'next' });
    expect(parseUnslopArgs([])).toEqual({ days: 30, runs: 3, dryRun: false });
  });

  test('rejects a bad value and run options without a model', () => {
    expect(parseUnslopArgs(['--days', '0'])).toBeUndefined();
    expect(parseUnslopArgs(['--days'])).toBeUndefined();
    expect(parseUnslopArgs(['--bogus', 'x'])).toBeUndefined();
    expect(parseUnslopArgs(['--dry-run'])).toBeUndefined();
    expect(parseUnslopArgs(['--runs', '2'])).toBeUndefined();
    expect(parseUnslopArgs(['--runs', '3'])).toBeUndefined();
  });
});

describe('unslop', () => {
  test('prints removal, insurance, the model table and the patterns, never transcript text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-unslop-repo-'));
    const outside = await mkdtemp(join(tmpdir(), 'lf-test-unslop-outside-'));
    await exec(['git', 'init', '-q', '-b', 'main'], { cwd: root });
    await put(root, '.claude-plugin/plugin.json', '{"name":"loopfactory"}\n');
    await put(root, 'skills/process/keep/SKILL.md', 'keep\n');
    await put(root, 'evals/history.jsonl', '');
    const dir = 'evals/cases/guard';
    await put(
      root,
      `${dir}/case.yaml`,
      'name: guard\ntags: [skill:keep, insurance]\nmax_turns: 5\nallowed_tools: [Bash]\n',
    );
    await put(root, `${dir}/prompt.md`, 'x\n');
    await put(root, `${dir}/fixture.sh`, 'true\n');
    await put(root, `${dir}/checks/ok.ts`, 'process.exit(0);\n');
    await exec(
      [
        'git',
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        'commit',
        '-qam',
        'x',
        '--allow-empty',
      ],
      { cwd: root },
    );
    const projects = join(outside, 'projects');
    await put(projects, 'p/a.jsonl', correction('s1', '2026-12-10'));
    await put(projects, 'p/b.jsonl', correction('s2', '2026-12-11'));
    const lines: string[] = [];
    const io = {
      log: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const code = await unslop(
      ['--projects', projects],
      io,
      root,
      {
        LOOPFACTORY_STATE_DIR: join(outside, 'state'),
        HOME: outside,
        PATH: process.env.PATH,
      },
      new Date('2026-12-12T12:00:00Z'),
    );
    const text = lines.join('\n');
    expect(code).toBe(0);
    expect(text).toContain('## Removal candidates');
    expect(text).toContain('- skill:keep: insurance, 0 uses');
    expect(text).toContain('correction push main');
    expect(text).not.toContain('otter-42');
    expect(text).not.toContain('/work/app');
  });
});

/** A synthetic session line in the fixture repo on `day`. */
function session(root: string, day: string): string {
  return JSON.stringify({
    type: 'assistant',
    sessionId: `s-${day}`,
    uuid: `u-${day}`,
    cwd: root,
    timestamp: `${day}T09:00:00Z`,
    message: { content: [{ type: 'text', text: 'ok' }] },
  });
}

async function commitOn(root: string, day: string): Promise<void> {
  await exec(['git', 'add', '-A'], { cwd: root });
  await exec(
    [
      'git',
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-qm',
      day,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${day}T12:00:00Z`,
        GIT_COMMITTER_DATE: `${day}T12:00:00Z`,
      },
    },
  );
}

describe('unslop and CLI verbs', () => {
  test('lists a verb unused in the window, not one shipped inside it or run by a workflow', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-unslop-verbs-'));
    const outside = await mkdtemp(join(tmpdir(), 'lf-test-unslop-outside-'));
    await exec(['git', 'init', '-q', '-b', 'main'], { cwd: root });
    await put(root, '.claude-plugin/plugin.json', '{"name":"loopfactory"}\n');
    await put(
      root,
      'src/cli.ts',
      "if (verb === 'slot') x();\nif (verb === 'release') y();\nif (verb === 'check') z();\n",
    );
    await put(
      root,
      'package.json',
      '{"scripts":{"loopfactory":"bun bin/loopfactory"}}\n',
    );
    await put(
      root,
      '.github/workflows/release.yml',
      'jobs:\n  r:\n    steps:\n      - run: bun run loopfactory release verify "$TAG"\n',
    );
    await commitOn(root, '2026-10-01');
    await put(
      root,
      'src/cli.ts',
      "if (verb === 'slot') x();\nif (verb === 'release') y();\nif (verb === 'check') z();\nif (verb === 'mutate') m();\n",
    );
    await commitOn(root, '2026-12-01');
    const projects = join(outside, 'projects');
    const days = Array.from(
      { length: 12 },
      (_, index) => `2026-11-${String(index + 15).padStart(2, '0')}`,
    );
    await put(
      projects,
      'p/sessions.jsonl',
      days.map((day) => session(root, day)).join('\n'),
    );
    await put(
      projects,
      'p/check.jsonl',
      JSON.stringify({
        type: 'assistant',
        sessionId: 's-check',
        uuid: 'u-check',
        cwd: root,
        timestamp: '2026-12-02T09:00:00Z',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 't-check',
              name: 'Bash',
              input: { command: 'bun bin/loopfactory check' },
            },
          ],
        },
      }),
    );
    const lines: string[] = [];
    const io = {
      log: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const code = await unslop(
      ['--projects', projects],
      io,
      root,
      {
        LOOPFACTORY_STATE_DIR: join(outside, 'state'),
        HOME: outside,
        PATH: process.env.PATH,
      },
      new Date('2026-12-12T12:00:00Z'),
    );
    const text = lines.join('\n');
    expect(code).toBe(0);
    expect(text).toContain(
      '- verb:slot: 0 uses since 2026-11-13, sessions on 13 days, shipped 2026-10-01',
    );
    expect(text).not.toContain('verb:mutate');
    expect(text).not.toContain('verb:release');
    expect(text).not.toContain('verb:check');
    expect(text).not.toContain('verb:ratchet');
  });
});

describe('unslop --model', () => {
  test('runs the ablation of every case on the new model, then compares', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-unslop-model-'));
    const outside = await mkdtemp(join(tmpdir(), 'lf-test-unslop-outside-'));
    await exec(['git', 'init', '-q', '-b', 'main'], { cwd: root });
    const lines: string[] = [];
    const io = {
      log: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const code = await unslop(
      ['--projects', join(outside, 'none'), '--model', 'next', '--dry-run'],
      io,
      root,
      {
        LOOPFACTORY_STATE_DIR: join(outside, 'state'),
        HOME: outside,
        PATH: process.env.PATH,
      },
    );
    expect(code).toBe(0);
    expect(lines).toContain('eval: no case selected');
    expect(lines).toContain('## Model claude-opus-5-5 -> next');
  });
});
