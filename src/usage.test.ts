import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseUsageArgs, usage } from './usage.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const SECRET = 'PROMPT-TEXT-MARKER';
const UNSAFE = ['/home/user/private/notes', 'tok_Ab12Cd34Ef56Gh78Ij90Kl12Mn34'];

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function skillLine(id: string, skill: string, cwd: string): string {
  return JSON.stringify({
    type: 'assistant',
    uuid: `u-${id}`,
    sessionId: 's1',
    cwd,
    timestamp: '2026-12-01T09:00:00.000Z',
    message: {
      content: [
        { type: 'text', text: SECRET },
        { type: 'tool_use', id, name: 'Skill', input: { skill, args: SECRET } },
        {
          type: 'tool_use',
          id: `${id}-bash`,
          name: 'Bash',
          input: { command: `bun run check && echo ${SECRET}` },
        },
      ],
    },
  });
}

async function setup(): Promise<Setup> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-usage-verb-'));
  made.push(dir);
  const repo = join(dir, 'app');
  await mkdir(join(repo, '.git'), { recursive: true });
  await writeFile(
    join(repo, 'package.json'),
    JSON.stringify({ scripts: { check: 'loopfactory check' } }),
  );
  const projects = join(dir, 'projects', 'app');
  await mkdir(projects, { recursive: true });
  const transcript = join(projects, 'session.jsonl');
  await writeFile(
    transcript,
    [
      skillLine('t1', 'handoff', repo),
      skillLine('t2', 'handoff', repo),
      ...UNSAFE.map((name, index) => skillLine(`x${index}`, name, repo)),
      '',
    ].join('\n'),
  );
  const state = join(dir, 'state');
  const lines: string[] = [];
  const io = {
    log: (line: string) => lines.push(line),
    error: (line: string) => lines.push(line),
  };
  const env = {
    LOOPFACTORY_STATE_DIR: state,
    CLAUDE_CONFIG_DIR: dir,
    HOME: dir,
  };
  return { dir, repo, transcript, state, lines, io, env };
}

describe('usage', () => {
  test('prints the counts, appends them to the counts file, and keeps them when transcripts go', async () => {
    const { transcript, state, lines, io, env } = await setup();
    expect(await usage([], io, env, NOW)).toBe(0);
    expect(lines[0]).toContain('1 transcripts read, 0 skipped');
    const handoff = lines.find((line) => line.includes('handoff'));
    expect(handoff).toMatch(/^ {2}handoff\s+2\s+app 2$/);
    expect(lines.find((line) => line.startsWith('  check'))).toMatch(
      /^ {2}check\s+4\s+app 4$/,
    );
    expect(lines.find((line) => line.startsWith('  app'))).toMatch(
      /^ {2}app\s+1 d, 1 s$/,
    );
    const file = await readFile(join(state, 'usage.jsonl'), 'utf8');

    await rm(transcript);
    lines.length = 0;
    expect(await usage([], io, env, NOW)).toBe(0);
    expect(lines.find((line) => line.includes('handoff'))).toBe(handoff);
    expect(await readFile(join(state, 'usage.jsonl'), 'utf8')).toBe(file);
  });

  test('stores and prints no text, path or token from the transcripts', async () => {
    const { state, lines, io, env } = await setup();
    expect(await usage([], io, env, NOW)).toBe(0);
    const file = await readFile(join(state, 'usage.jsonl'), 'utf8');
    const printed = lines.slice(1).join('\n');
    for (const text of [SECRET, ...UNSAFE]) {
      expect(file).not.toContain(text);
      expect(printed).not.toContain(text);
    }
    expect(printed).toContain('(invalid name)');
  });

  test('does not recount a closed day when the repo folder is gone', async () => {
    const { repo, state, lines, io, env } = await setup();
    expect(await usage([], io, env, NOW)).toBe(0);
    const file = await readFile(join(state, 'usage.jsonl'), 'utf8');
    expect(file).toContain('{"closed":"2026-12-01"}');

    await rm(join(repo, '.git'), { recursive: true });
    lines.length = 0;
    expect(await usage([], io, env, NOW)).toBe(0);
    expect(lines.join('\n')).not.toContain('(no repo)');
    expect(await readFile(join(state, 'usage.jsonl'), 'utf8')).toBe(file);
  });

  test('skips an unreadable transcript without naming it and closes no day', async () => {
    const { dir, state, lines, io, env } = await setup();
    const locked = join(dir, 'projects', 'app', 'locked.jsonl');
    await writeFile(locked, `${skillLine('t9', 'review', dir)}\n`);
    await chmod(locked, 0o000);
    const code = await usage([], io, env, NOW);
    await chmod(locked, 0o600);
    expect(code).toBe(0);
    expect(lines[0]).toContain('1 transcripts read, 1 skipped');
    expect(lines.join('\n')).not.toContain('locked');
    const file = await readFile(join(state, 'usage.jsonl'), 'utf8');
    expect(file).not.toContain('"closed"');
  });

  test('reports a failure by its error code only', async () => {
    const { dir, lines, io, env } = await setup();
    const blocked = join(dir, 'blocked');
    await writeFile(blocked, '');
    const code = await usage(
      [],
      io,
      { ...env, LOOPFACTORY_STATE_DIR: join(blocked, 'state') },
      NOW,
    );
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^usage: failed \(E[A-Z]+\)$/);
  });

  test('refuses a counts file inside a repo', async () => {
    const { repo, lines, io, env } = await setup();
    const inside = { ...env, LOOPFACTORY_STATE_DIR: join(repo, 'state') };
    expect(await usage([], io, inside, NOW)).toBe(2);
    expect(lines.join('\n')).toContain('inside a repo');
  });

  test('rejects unknown or malformed options', async () => {
    const { lines, io, env } = await setup();
    expect(await usage(['--days'], io, env, NOW)).toBe(2);
    expect(lines[0]).toStartWith('usage: loopfactory usage');
  });
});

describe('parseUsageArgs', () => {
  test('reads the options', () => {
    expect(parseUsageArgs([])).toEqual({ days: 30, windows: 1 });
    expect(
      parseUsageArgs([
        '--days',
        '7',
        '--windows',
        '3',
        '--repo',
        'app',
        '--projects',
        '/p',
      ]),
    ).toEqual({ days: 7, windows: 3, repo: 'app', projects: '/p' });
  });

  test('rejects bad values', () => {
    for (const args of [
      ['--days', '0'],
      ['--days', 'x'],
      ['--days', '3651'],
      ['--windows', '13'],
      ['--repo'],
      ['--repo', '--days'],
      ['--other', '1'],
    ])
      expect(parseUsageArgs(args)).toBeUndefined();
  });
});

interface Setup {
  dir: string;
  repo: string;
  transcript: string;
  state: string;
  lines: string[];
  io: { log: (line: string) => void; error: (line: string) => void };
  env: Record<string, string>;
}
