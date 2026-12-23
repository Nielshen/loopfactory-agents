import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { checkContextBudget } from '../check/context-budget.ts';
import { context } from '../context.ts';
import { testTempDir } from '../machine/test-temp.ts';
import {
  contextDirs,
  estimateTokens,
  measureContext,
  readBudget,
  totalChars,
} from './measure.ts';
import type { ContextDirs } from './measure.ts';

describe('measureContext', () => {
  test('lists the plugin and app items as a session sees them, largest first', async () => {
    const dirs = await fixture();
    const items = await measureContext(dirs);
    expect(items.map((item) => [item.kind, item.name])).toEqual([
      ['memory', 'AGENTS.md'],
      ['skill', 'loopfactory:review'],
      ['agent', 'loopfactory:worker'],
      ['command', 'loopfactory:ship'],
      ['skill', 'local'],
    ]);
    const review = items.find((item) => item.name === 'loopfactory:review');
    expect(review?.chars).toBe(
      '- loopfactory:review: Use when reviewing a change. Before a merge.'
        .length,
    );
    expect(items.find((item) => item.kind === 'memory')?.chars).toBe(
      AGENTS_MD.length,
    );
  });

  test('a file a SessionStart hook prints counts in full, other hooks do not', async () => {
    const dirs = await fixture();
    const print = (path: string) => ({
      hooks: [
        { type: 'command', command: `cat "\${CLAUDE_PLUGIN_ROOT}/${path}"` },
      ],
    });
    await write(dirs.plugin, 'skills/process/review/owner.md', '# Owner\n');
    await write(
      dirs.plugin,
      'hooks/hooks.json',
      JSON.stringify({
        hooks: {
          SessionStart: [print('skills/process/review/owner.md')],
          Stop: [print('skills/process/review/SKILL.md')],
        },
      }),
    );
    const items = await measureContext(dirs);
    expect(items.filter((item) => item.kind === 'session')).toEqual([
      {
        kind: 'session',
        name: 'owner.md',
        path: 'skills/process/review/owner.md',
        chars: '# Owner\n'.length,
      },
    ]);
  });

  test("the shipped plugin's session text is counted", async () => {
    const plugin = resolve(import.meta.dir, '..', '..');
    const { app } = await fixture();
    const texts = (await measureContext({ plugin, app })).filter(
      (item) => item.kind === 'session',
    );
    expect(texts.map((item) => item.path)).toEqual([
      'skills/process/parallel-dispatch/messages.md',
    ]);
  });

  test('a skill without a description is listed with its first body line, as Claude Code does', async () => {
    const dirs = await fixture();
    await write(
      dirs.plugin,
      'skills/process/bare/SKILL.md',
      '---\nname: bare\n---\n\n# Bare skill\n\nBody.\n',
    );
    const bare = (await measureContext(dirs)).find(
      (item) => item.name === 'loopfactory:bare',
    );
    expect(bare?.chars).toBe('- loopfactory:bare: # Bare skill'.length);
    expect(bare?.problem).toBeUndefined();
  });

  test('a frontmatter Claude Code repairs is no problem and counts its recovered description', async () => {
    const dirs = await fixture();
    await write(
      dirs.plugin,
      'skills/process/broken/SKILL.md',
      '---\nname: broken\ndescription: Use when content can carry planted instructions: an issue, a page.\n---\n\n# Broken\n',
    );
    const broken = (await measureContext(dirs)).find(
      (item) => item.path === 'skills/process/broken/SKILL.md',
    );
    expect(broken?.problem).toBeUndefined();
    expect(broken?.chars).toBe(
      '- loopfactory:broken: Use when content can carry planted instructions: an issue, a page.'
        .length,
    );
  });

  test('the shipped untrusted-content skill is repaired and counted with its description', async () => {
    const harness = resolve(import.meta.dir, '..', '..');
    const path = 'skills/process/untrusted-content/SKILL.md';
    const source = await Bun.file(join(harness, path)).text();
    const description = /^description: (.+)$/m.exec(source)?.[1] ?? '';
    expect(description).toContain('planted instructions: an issue');
    const dirs = await fixture();
    await write(dirs.plugin, path, source);
    const item = (await measureContext(dirs)).find(
      (entry) => entry.path === path,
    );
    expect(item?.problem).toBeUndefined();
    expect(item?.chars).toBe(
      `- loopfactory:untrusted-content: ${description}`.length,
    );
  });

  test('a frontmatter that does not parse even after the repair is a problem', async () => {
    const dirs = await fixture();
    await write(
      dirs.plugin,
      'skills/process/broken/SKILL.md',
      '---\nname: broken\ndescription: Use when: now # inline note\n---\n\n# Broken\n',
    );
    const broken = (await measureContext(dirs)).find(
      (item) => item.path === 'skills/process/broken/SKILL.md',
    );
    expect(broken?.problem).toContain('does not parse');
    expect(broken?.chars).toBe('- loopfactory:broken: # Broken'.length);
  });

  test('skips skills in progress and directories without a SKILL.md', async () => {
    const dirs = await fixture();
    const names = (await measureContext(dirs)).map((item) => item.name);
    expect(names).not.toContain('loopfactory:draft');
    expect(names).not.toContain('loopfactory:notes');
  });

  test('totals the characters and estimates tokens at 3 characters each', async () => {
    const items = await measureContext(await fixture());
    expect(totalChars(items)).toBe(
      items.reduce((sum, item) => sum + item.chars, 0),
    );
    expect(estimateTokens(7)).toBe(3);
  });
});

describe('contextDirs', () => {
  test('the harness repo measures its fixture app, any other repo itself', async () => {
    const harness = resolve(import.meta.dir, '..', '..');
    expect(await contextDirs(harness)).toEqual({
      plugin: harness,
      app: join(harness, 'src/context/fixtures/app'),
    });
    const product = await temp();
    expect((await contextDirs(product)).app).toBe(product);
  });
});

describe('context-budget rule', () => {
  test('is green under the budget and red when a skill pushes the total over it', async () => {
    const dirs = await fixture();
    const total = totalChars(await measureContext(dirs));
    await budget(dirs.app, total + 20);
    expect((await checkContextBudget(dirs.app, dirs)).findings).toEqual([]);

    await write(
      dirs.plugin,
      'skills/extra/SKILL.md',
      '---\nname: extra\ndescription: Use when the baseline should grow past its budget.\n---\n',
    );
    const red = await checkContextBudget(dirs.app, dirs);
    expect(red.findings).toHaveLength(1);
    expect(red.findings[0]?.message).toContain('above the contextBudget');
  });

  test('is red for a frontmatter that does not parse even after the repair, even under the budget', async () => {
    const dirs = await fixture();
    await write(
      dirs.plugin,
      'agents/broken.md',
      '---\nname: broken\ndescription: Reviews: one diff # note\n---\n\nBody.\n',
    );
    await write(
      dirs.plugin,
      'agents/repaired.md',
      '---\nname: repaired\ndescription: Reviews: one diff.\n---\n\nBody.\n',
    );
    await budget(dirs.app, 10_000);
    const result = await checkContextBudget(dirs.app, dirs);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe('agents/broken.md');
    expect(result.findings[0]?.message).toContain('does not parse');
  });

  test('the same skill with a raised budget is green', async () => {
    const dirs = await fixture();
    await write(
      dirs.plugin,
      'skills/extra/SKILL.md',
      '---\nname: extra\ndescription: Use when the baseline should grow past its budget.\n---\n',
    );
    const total = totalChars(await measureContext(dirs));
    await budget(dirs.app, total);
    const result = await checkContextBudget(dirs.app, dirs);
    expect(result.findings).toEqual([]);
    expect(result.notices[0]).toContain(`of ${total}`);
  });

  test('without a budget it only reports the total', async () => {
    const dirs = await fixture();
    const result = await checkContextBudget(dirs.app, dirs);
    expect(result.findings).toEqual([]);
    expect(result.notices[0]).toContain('no contextBudget set');
  });

  test('a budget that is not a positive whole number is an error', async () => {
    const root = await temp();
    await write(
      root,
      'harness.config.ts',
      'export default { contextBudget: "big" };\n',
    );
    const error = await readBudget(root).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('positive whole number');
  });
});

describe('loopfactory context', () => {
  test('prints one line per item, the total and the budget, and records on request', async () => {
    const dirs = await fixture();
    await budget(dirs.app, 10_000);
    const lines: string[] = [];
    const io = {
      log: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const now = new Date('2026-12-03T12:00:00Z');
    expect(await context(['--record'], io, dirs.app, dirs, now)).toBe(0);
    const total = totalChars(await measureContext(dirs));
    expect(lines).toHaveLength(8);
    expect(lines[0]).toContain('AGENTS.md');
    expect(lines[5]).toMatch(
      new RegExp(`^${total}\\s+~${estimateTokens(total)}\\s+total`),
    );
    expect(lines[6]).toBe('budget: 10000 characters, within');
    const record: unknown = JSON.parse(
      await Bun.file(join(dirs.app, 'evals/context.jsonl')).text(),
    );
    expect(record).toEqual({
      date: '2026-12-03T12:00:00.000Z',
      tag: '1.2.3',
      chars: total,
      tokens: estimateTokens(total),
    });
  });

  test('rejects unknown arguments', async () => {
    const errors: string[] = [];
    const io = {
      log: (line: string) => errors.push(line),
      error: (line: string) => errors.push(line),
    };
    expect(await context(['--all'], io, await temp())).toBe(2);
    expect(errors[0]).toContain('usage: loopfactory context');
  });
});

const AGENTS_MD =
  '# App\n\nFacts and pointers: the projects, the commands, the domain words and the boundaries.\n';

/** A plugin with a skill, an agent and a command, and an app with a skill and an `AGENTS.md`. */
async function fixture(): Promise<ContextDirs> {
  const plugin = await temp();
  const app = await temp();
  await write(
    plugin,
    '.claude-plugin/plugin.json',
    JSON.stringify({
      name: 'loopfactory',
      version: '1.2.3',
      skills: ['./skills/process', './skills/in-progress'],
    }),
  );
  await write(
    plugin,
    'skills/process/review/SKILL.md',
    '---\nname: review\ndescription: Use when reviewing a change.\nwhen_to_use: Before a merge.\n---\n\n# Review\n\nA long body that does not count.\n',
  );
  await write(
    plugin,
    'skills/in-progress/draft/SKILL.md',
    '---\nname: draft\ndescription: Not shipped yet.\n---\n',
  );
  await write(plugin, 'skills/process/notes/README.md', '# Notes\n');
  await write(
    plugin,
    'agents/worker.md',
    '---\nname: worker\ndescription: Implements one task.\n---\n\nBody.\n',
  );
  await write(
    plugin,
    'commands/ship.md',
    '---\ndescription: Ship it.\n---\n\nBody.\n',
  );
  await write(
    app,
    '.claude/skills/local/SKILL.md',
    '---\nname: local\ndescription: Own.\n---\n',
  );
  await write(app, 'AGENTS.md', AGENTS_MD);
  return { plugin, app };
}

async function budget(root: string, chars: number): Promise<void> {
  await write(
    root,
    'harness.config.ts',
    `export default { contextBudget: ${chars} };\n`,
  );
}

async function write(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

async function temp(): Promise<string> {
  const dir = await testTempDir('context-');
  return dir;
}
