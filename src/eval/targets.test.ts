import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import {
  WORKTREE,
  agentTargets,
  atCommit,
  caseNames,
  hashCase,
  hashTargets,
  isGuardFile,
  isHookFile,
  isPromptText,
  layoutOf,
  pluginLayout,
  pluginNames,
  targetOf,
  targetPlugins,
} from './targets.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-targets-'));
  made.push(root);
  await git(root, 'init', '-q', '-b', 'main');
  await put(root, '.claude-plugin/plugin.json', '{"name":"p"}\n');
  await put(root, 'skills/tdd-loop/SKILL.md', 'loop\n');
  await put(root, 'skills/tdd-loop/scripts/red.sh', 'red\n');
  await put(root, 'agents/reviewer.md', 'review\n');
  await put(root, 'evals/cases/first/case.yaml', 'name: first\n');
  await put(root, 'evals/cases/first/checks/a.ts', 'a\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('targetOf', () => {
  const plain = layoutOf({});

  test('maps skill and agent files of the default layout to their tag', () => {
    expect(targetOf('skills/tdd-loop/SKILL.md', plain)).toBe('skill:tdd-loop');
    expect(targetOf('skills/bun/scripts/x.ts', plain)).toBe('skill:bun');
    expect(targetOf('agents/reviewer.md', plain)).toBe('agent:reviewer');
  });

  test('maps nothing else, so prompt-tdd can report it', () => {
    expect(targetOf('skills/README.md', plain)).toBeUndefined();
    expect(targetOf('agents/notes.txt', plain)).toBeUndefined();
    expect(targetOf('agents/reviewer/prompt.md', plain)).toBeUndefined();
    expect(targetOf('src/eval.ts', plain)).toBeUndefined();
    expect(isPromptText('skills/README.md', plain)).toBe(true);
    expect(isPromptText('src/eval.ts', plain)).toBe(false);
  });

  test('leaves skills in progress out: they are not shipped', () => {
    const layout = layoutOf({ skills: './skills/process' });
    const path = 'skills/in-progress/worker-report/SKILL.md';
    expect(targetOf(path, plain)).toBeUndefined();
    expect(targetOf(path, layout)).toBeUndefined();
    expect(isPromptText(path, plain)).toBe(false);
    expect(isPromptText(path, layout)).toBe(false);
  });

  test('follows the directories and files the manifest declares', () => {
    const layout = layoutOf({
      skills: ['./skills/process/', './skills/domain'],
      agents: ['./team/', './extra/lead.md'],
    });
    expect(targetOf('skills/process/tdd-loop/SKILL.md', layout)).toBe(
      'skill:tdd-loop',
    );
    expect(targetOf('skills/domain/bun/SKILL.md', layout)).toBe('skill:bun');
    expect(targetOf('team/planner.md', layout)).toBe('agent:planner');
    expect(targetOf('extra/lead.md', layout)).toBe('agent:lead');
    expect(targetOf('skills/process/SKILL.md', layout)).toBeUndefined();
    expect(isPromptText('team/notes.txt', layout)).toBe(true);
  });
});

describe('pluginLayout', () => {
  test('reads the manifest at a commit and in the working tree', async () => {
    const root = await repo();
    const head = await git(root, 'rev-parse', 'HEAD');
    await put(
      root,
      '.claude-plugin/plugin.json',
      '{"name":"p","skills":"./skills/process"}\n',
    );
    expect((await pluginLayout(root, WORKTREE)).skillDirs).toEqual([
      'skills',
      'skills/process',
    ]);
    expect((await pluginLayout(root, atCommit(head))).skillDirs).toEqual([
      'skills',
    ]);
  });
});

describe('opt-in plugins of the marketplace', () => {
  async function withOptIn(): Promise<string> {
    const root = await repo();
    await put(
      root,
      '.claude-plugin/marketplace.json',
      JSON.stringify({
        name: 'm',
        plugins: [
          { name: 'p', source: './' },
          { name: 'startup', source: './plugins/startup' },
          { name: 'remote', source: { source: 'github', repo: 'o/r' } },
          { name: 'escape', source: './plugins/../../outside' },
          { name: 'absolute', source: '/etc/plugin' },
        ],
      }),
    );
    await put(
      root,
      'plugins/startup/.claude-plugin/plugin.json',
      '{"name":"p-startup","agents":["./team/"]}\n',
    );
    await put(root, 'plugins/startup/skills/offer/SKILL.md', 'offer\n');
    await put(root, 'plugins/startup/agents/analyst.md', 'analyst\n');
    await put(root, 'plugins/startup/team/lead.md', 'lead\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'startup');
    return root;
  }

  test('their skills and agents are prompt text and targets of their own', async () => {
    const root = await withOptIn();
    const layout = await pluginLayout(root, WORKTREE);
    expect(layout.pluginDirs).toEqual(['plugins/startup']);
    expect(layout.skillDirs).toEqual(['skills', 'plugins/startup/skills']);
    expect(targetOf('plugins/startup/skills/offer/SKILL.md', layout)).toBe(
      'skill:offer',
    );
    expect(targetOf('plugins/startup/agents/analyst.md', layout)).toBe(
      'agent:analyst',
    );
    expect(targetOf('plugins/startup/team/lead.md', layout)).toBe('agent:lead');
    expect(targetOf('plugins/startup/README.md', layout)).toBeUndefined();
    expect(isPromptText('plugins/startup/skills/notes.md', layout)).toBe(true);
    expect(
      isPromptText('plugins/startup/.claude-plugin/plugin.json', layout),
    ).toBe(false);
    const head = await git(root, 'rev-parse', 'HEAD~1');
    expect((await pluginLayout(root, atCommit(head))).pluginDirs).toEqual([]);
  });

  test('a case loads an opt-in plugin only when one of its targets lives there', async () => {
    const root = await withOptIn();
    expect(
      await targetPlugins(root, ['skill:offer', 'skill:tdd-loop'], WORKTREE),
    ).toEqual(['plugins/startup']);
    expect(await targetPlugins(root, ['skill:tdd-loop'], WORKTREE)).toEqual([]);
    const before = await git(root, 'rev-parse', 'HEAD~1');
    expect(
      await targetPlugins(root, ['skill:offer'], atCommit(before)),
    ).toEqual([]);
  });

  test('names every plugin: the manifest name, else the marketplace entry', async () => {
    const root = await withOptIn();
    expect(await pluginNames(root, WORKTREE)).toEqual(['p', 'p-startup']);
    await put(root, 'plugins/startup/.claude-plugin/plugin.json', '{}\n');
    expect(await pluginNames(root, WORKTREE)).toEqual(['p', 'startup']);
  });
});

describe('hashTargets', () => {
  test('is equal at the commit and in an unchanged working tree', async () => {
    const root = await repo();
    const head = await git(root, 'rev-parse', 'HEAD');
    expect(await hashTargets(root, ['skill:tdd-loop'], WORKTREE)).toBe(
      await hashTargets(root, ['skill:tdd-loop'], atCommit(head)),
    );
  });

  test('changes with any file of the target, not with other targets', async () => {
    const root = await repo();
    const before = await hashTargets(root, ['skill:tdd-loop'], WORKTREE);
    await put(root, 'agents/reviewer.md', 'other\n');
    expect(await hashTargets(root, ['skill:tdd-loop'], WORKTREE)).toBe(before);
    await put(root, 'skills/tdd-loop/scripts/red.sh', 'changed\n');
    expect(await hashTargets(root, ['skill:tdd-loop'], WORKTREE)).not.toBe(
      before,
    );
  });

  test('counts the hooks into every agent target, not into a skill', async () => {
    const root = await repo();
    const agent = await hashTargets(root, ['agent:reviewer'], WORKTREE);
    const skill = await hashTargets(root, ['skill:tdd-loop'], WORKTREE);
    await put(root, 'hooks/report-cap.ts', 'cap\n');
    expect(await hashTargets(root, ['agent:reviewer'], WORKTREE)).not.toBe(
      agent,
    );
    expect(await hashTargets(root, ['skill:tdd-loop'], WORKTREE)).toBe(skill);
    expect(isHookFile('hooks/report-cap.ts')).toBe(true);
    expect(isHookFile('src/hooks/x.ts')).toBe(false);
  });

  test('a tool guard stays in the agent hash, so its change stales records', async () => {
    const root = await repo();
    const agent = await hashTargets(root, ['agent:reviewer'], WORKTREE);
    await put(root, 'hooks/guards/secret-guard.ts', 'guard\n');
    expect(await hashTargets(root, ['agent:reviewer'], WORKTREE)).not.toBe(
      agent,
    );
    expect(isGuardFile('hooks/guards/secret-guard.ts')).toBe(true);
    expect(isGuardFile('hooks/report-cap.ts')).toBe(false);
  });

  test('lists the agent targets that exist', async () => {
    const root = await repo();
    expect(await agentTargets(root, WORKTREE)).toEqual(['agent:reviewer']);
  });

  test('hashes a target that does not exist yet like the empty set', async () => {
    const root = await repo();
    expect(await hashTargets(root, ['skill:new-one'], WORKTREE)).toBe(
      await hashTargets(root, [], WORKTREE),
    );
  });
});

describe('hashCase and caseNames', () => {
  test('a case hash follows its files and ignores other cases', async () => {
    const root = await repo();
    const before = await hashCase(root, 'first');
    await put(root, 'evals/cases/second/case.yaml', 'name: second\n');
    expect(await hashCase(root, 'first')).toBe(before);
    await put(root, 'evals/cases/first/checks/a.ts', 'b\n');
    expect(await hashCase(root, 'first')).not.toBe(before);
    expect(await caseNames(root)).toEqual(['first', 'second']);
  });
});
