import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './check/shared.ts';
import { parseUnslopArgs, unslop } from './unslop.ts';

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
    const root = await mkdtemp(join(tmpdir(), 'unslop-repo-'));
    const outside = await mkdtemp(join(tmpdir(), 'unslop-outside-'));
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

describe('unslop --model', () => {
  test('runs the ablation of every case on the new model, then compares', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unslop-model-'));
    const outside = await mkdtemp(join(tmpdir(), 'unslop-outside-'));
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
