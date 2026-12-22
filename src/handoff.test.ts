import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { branchPlan, handoff, parseHandoffArgs } from './handoff.ts';
import { testTempDir } from './machine/test-temp.ts';
import { fakeGithub } from './stack/fake-github.ts';
import type { FakeGithub } from './stack/fake-github.ts';

/** Git fixtures and fake `gh` calls take seconds; more under load. */
const SLOW = 30_000;

const BODY =
  '## Summary\n\nAdds the cart.\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: started.\nFriction: none\n<!-- handoff:end -->\n';
const PLAN = `tasks:
  - id: T1
    goal: Products go into the cart
    files: [src/cart.ts]
    interface: "add(cart: Cart, product: Product): Cart"
    covers: [AC-1]
  - id: T2
    goal: The cart sums its products
    files: [src/total.ts]
    depends_on: [T1]
    interface: "total(cart: Cart): number"
    covers: [AC-2]
`;

function capture(): {
  io: { log: (l: string) => void; error: (l: string) => void };
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { log: (l) => out.push(l), error: (l) => err.push(l) },
    out,
    err,
  };
}

/** A repo with a two-task stack: `feat/9-shop-t1` (PR #1) under `feat/9-shop-t2` (PR #2). */
async function shopStack(): Promise<FakeGithub> {
  const gh = await fakeGithub('lf-handoff-');
  await mkdir(join(gh.repo, 'docs', 'specs'), { recursive: true });
  await writeFile(join(gh.repo, 'docs', 'specs', 'shop.plan.yaml'), PLAN);
  await gh.git(['add', '.']);
  await gh.git(['commit', '--quiet', '-m', 'docs: plan']);
  await gh.git(['push', '--quiet', 'origin', 'main']);
  for (const [branch, base, file] of [
    ['feat/9-shop-t1', 'main', 'cart.ts'],
    ['feat/9-shop-t2', 'feat/9-shop-t1', 'total.ts'],
  ] as const) {
    await gh.git(['switch', '--quiet', '-c', branch, base]);
    await writeFile(join(gh.repo, file), 'export {};\n');
    await gh.git(['add', '.']);
    await gh.git(['commit', '--quiet', '-m', `feat: ${file}`]);
    await gh.git(['push', '--quiet', 'origin', branch]);
  }
  await gh.addPr({
    title: 'feat: cart',
    body: `${BODY}\nPart of #9\n`,
    baseRefName: 'main',
    headRefName: 'feat/9-shop-t1',
  });
  await gh.addPr({
    title: 'feat: total',
    body: `${BODY}\nCloses #9\n`,
    baseRefName: 'feat/9-shop-t1',
    headRefName: 'feat/9-shop-t2',
  });
  return gh;
}

describe('parseHandoffArgs', () => {
  test('reads one mode and refuses mixed or unknown flags', () => {
    expect(parseHandoffArgs([])).toEqual({ mode: 'show' });
    expect(parseHandoffArgs(['--write', 'h.md', '--pr', '3'])).toEqual({
      mode: 'write',
      source: 'h.md',
      pr: 3,
    });
    expect(parseHandoffArgs(['--plan', '--task', 't2'])).toEqual({
      mode: 'plan',
      task: 'T2',
    });
    expect(parseHandoffArgs(['--line', 'src/a.ts:12'])).toEqual({
      mode: 'line',
      line: { path: 'src/a.ts', line: 12 },
    });
    expect(parseHandoffArgs(['--init', 'body.md'])).toEqual({
      mode: 'init',
      source: 'body.md',
    });
    expect(parseHandoffArgs(['--body', '--pr', '2'])).toEqual({
      mode: 'body',
      pr: 2,
    });
    expect(parseHandoffArgs(['--body', '-'])).toEqual({
      mode: 'body',
      source: '-',
    });
    expect(parseHandoffArgs(['--body', '--check'])).toBeUndefined();
    expect(parseHandoffArgs(['--init', 'b.md', '--pr', '2'])).toBeUndefined();
    expect(parseHandoffArgs(['--stack', '--check'])).toBeUndefined();
    expect(parseHandoffArgs(['--task', 'T1'])).toBeUndefined();
    expect(parseHandoffArgs(['--line', 'a.ts:1', '--pr', '2'])).toBeUndefined();
    expect(parseHandoffArgs(['--repo', 'not a repo'])).toBeUndefined();
  });

  test('reads the slug and task of a stack branch', () => {
    expect(branchPlan('feat/9-shop-t2')).toEqual({ slug: 'shop', task: 'T2' });
    expect(branchPlan('fix/cart-total')).toEqual({
      slug: 'cart-total',
      task: undefined,
    });
    expect(branchPlan('main')).toBeUndefined();
  });
});

describe('handoff --init', () => {
  test('writes the skeleton of the configured sections above the handoff, never over a file', async () => {
    const dir = await testTempDir('handoff-init-');
    await writeFile(
      join(dir, 'harness.config.ts'),
      "export default { prBody: { headings: ['Summary', 'Risk', 'Findings'] } };\n",
    );
    const file = join(dir, 'body.md');
    const run = capture();
    expect(await handoff(['--init', file], run.io, dir, process.env)).toBe(0);
    const body = await readFile(file, 'utf8');
    expect(body).toBe(
      [
        '## Summary',
        '',
        '## Risk',
        '',
        '## Findings',
        '',
        '<!-- handoff:start -->',
        '## Handoff',
        '',
        'Friction: none',
        'Lesson: none',
        '<!-- handoff:end -->',
        '',
      ].join('\n'),
    );
    const again = capture();
    expect(await handoff(['--init', file], again.io, dir, process.env)).toBe(1);
    expect(again.err.join('\n')).toContain('already exists');
    const printed = capture();
    expect(await handoff(['--init', '-'], printed.io, dir, process.env)).toBe(
      0,
    );
    expect(printed.out.join('\n')).toBe(body.trimEnd());
  });
});

describe('handoff against a fake GitHub', () => {
  test(
    'a lesson without a rule: refused for an agent in a warn repo, a warning for a person',
    async () => {
      const gh = await shopStack();
      await writeFile(
        join(gh.repo, 'harness.config.ts'),
        "export default { check: { lint: 'warn' } };\n",
      );
      const file = join(gh.root, 'handoff.md');
      await writeFile(
        file,
        '## Handoff\n\nState: T2 green.\nFriction: none\nLesson: x leaks\n',
      );
      const person = { ...gh.env, CLAUDECODE: '0', LOOPFACTORY_AGENT: '0' };
      const agent = { ...person, CLAUDECODE: '1' };
      const refused = capture();
      expect(await handoff(['--write', file], refused.io, gh.repo, agent)).toBe(
        1,
      );
      expect(refused.err.join('\n')).toContain(
        'the lesson "x leaks" names no rule',
      );
      const warned = capture();
      expect(await handoff(['--write', file], warned.io, gh.repo, person)).toBe(
        0,
      );
      expect(warned.err.join('\n')).toContain(
        'warning: PR #2: the lesson "x leaks"',
      );
      const checked = capture();
      expect(await handoff(['--check'], checked.io, gh.repo, agent)).toBe(1);
      expect(await handoff(['--check'], capture().io, gh.repo, person)).toBe(0);
    },
    SLOW,
  );

  test(
    'writes the handoff through a body file and prints it',
    async () => {
      const gh = await shopStack();
      const file = join(gh.root, 'handoff.md');
      await writeFile(file, '## Handoff\n\nState: T2 green.\nNext: review.\n');
      const written = capture();
      expect(
        await handoff(['--write', file], written.io, gh.repo, gh.env),
      ).toBe(0);
      const calls = await gh.calls();
      expect(calls.some((call) => call[1] === 'edit')).toBe(false);
      const edits = calls.filter((call) => call.includes('PATCH'));
      expect(edits).toHaveLength(1);
      expect(edits[0]?.slice(0, 4)).toEqual([
        'api',
        '-X',
        'PATCH',
        'repos/{owner}/{repo}/pulls/2',
      ]);
      expect(edits[0]?.some((arg) => arg.startsWith('body=@'))).toBe(true);
      expect(edits[0]?.some((arg) => arg.includes('State: T2'))).toBe(false);
      const shown = capture();
      expect(await handoff([], shown.io, gh.repo, gh.env)).toBe(0);
      expect(shown.out.join('\n')).toContain('State: T2 green.');
      const body = (await gh.state()).prs[1]?.body ?? '';
      expect(body).toContain('<!-- handoff:start -->');
      expect(body.indexOf('## Findings')).toBeLessThan(
        body.indexOf('<!-- handoff:start -->'),
      );
    },
    SLOW,
  );

  test(
    'puts a new handoff above the attribution lines at the end of the body',
    async () => {
      const gh = await shopStack();
      const attribution =
        '🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nhttps://claude.ai/code/session_x';
      await gh.update({
        number: 2,
        pr: {
          body: `## Summary\n\nAdds the total.\n\n### Findings\n\nNone.\n\nCloses #9\n\n${attribution}\n`,
        },
      });
      const file = join(gh.root, 'handoff.md');
      await writeFile(file, 'State: T2 green.\n');
      expect(
        await handoff(
          ['--write', file, '--pr', '2'],
          capture().io,
          gh.repo,
          gh.env,
        ),
      ).toBe(0);
      const body = (await gh.state()).prs[1]?.body ?? '';
      expect(body.indexOf('<!-- handoff:end -->')).toBeGreaterThan(-1);
      expect(body.indexOf('<!-- handoff:end -->')).toBeLessThan(
        body.indexOf('🤖 Generated with'),
      );
      expect(body.trimEnd().endsWith('session_x')).toBe(true);
    },
    SLOW,
  );

  test(
    'refuses a write that adds a closing keyword below the top',
    async () => {
      const gh = await shopStack();
      const file = join(gh.root, 'handoff.md');
      await writeFile(file, 'State: done. Closes #9\n');
      const run = capture();
      expect(
        await handoff(['--write', file, '--pr', '1'], run.io, gh.repo, gh.env),
      ).toBe(1);
      expect(run.err.join('\n')).toContain('below the top of its stack');
      expect((await gh.calls()).some((call) => call.includes('PATCH'))).toBe(
        false,
      );
    },
    SLOW,
  );

  test(
    '--stack writes the stack into every PR, --check passes them',
    async () => {
      const gh = await shopStack();
      const run = capture();
      expect(await handoff(['--stack'], run.io, gh.repo, gh.env)).toBe(0);
      const [bottom, top] = (await gh.state()).prs;
      expect(bottom?.body).toContain('Part of #9');
      expect(bottom?.body).toContain('1. **#1** ← this PR');
      expect(bottom?.body).toContain('Plan: `docs/specs/shop.plan.yaml`');
      expect(top?.body).toContain('Issue: #9');
      expect(top?.body).toContain('2. **#2** ← this PR');
      for (const pr of ['1', '2']) {
        const checked = capture();
        expect(
          await handoff(['--check', '--pr', pr], checked.io, gh.repo, gh.env),
        ).toBe(0);
      }
    },
    SLOW,
  );

  test(
    '--body prints the whole description and refuses to break it',
    async () => {
      const gh = await shopStack();
      const said: string[] = [];
      const say = (line: string): number => said.push(line);
      const io = { log: say, error: say };
      const run = async (...args: string[]): Promise<number> =>
        handoff(['--body', ...args, '--pr', '2'], io, gh.repo, gh.env);
      const before = (await gh.state()).prs[1]?.body ?? '';
      expect(await run()).toBe(0);
      expect(said).toEqual([before]);
      const file = join(gh.root, 'body.md');
      await writeFile(file, before.replace('<!-- handoff:end -->', ''));
      expect(await run(file)).toBe(1);
      expect((await gh.state()).prs[1]?.body).toBe(before);
      const after = before.replace('Summary\n', 'Summary\n\nMore.\n');
      await writeFile(file, after);
      expect(await run(file)).toBe(0);
      expect((await gh.state()).prs[1]?.body).toBe(after);
    },
    SLOW,
  );

  test(
    '--check names a missing section',
    async () => {
      const gh = await shopStack();
      await gh.addPr({
        title: 'feat: x',
        body: '## Summary\n\nx',
        baseRefName: 'main',
        headRefName: 'feat/x',
      });
      const run = capture();
      expect(
        await handoff(['--check', '--pr', '3'], run.io, gh.repo, gh.env),
      ).toBe(1);
      expect(run.err.join('\n')).toContain('no "## Findings"');
    },
    SLOW,
  );

  test(
    '--plan prints the task of the stack branch with its interface',
    async () => {
      const gh = await shopStack();
      const run = capture();
      expect(await handoff(['--plan'], run.io, gh.repo, gh.env)).toBe(0);
      const text = run.out.join('\n');
      expect(text).toContain('T2: The cart sums its products');
      expect(text).toContain('interface: total(cart: Cart): number');
      expect(text).not.toContain('T1:');
      const missing = capture();
      expect(
        await handoff(['--plan', '--task', 'T7'], missing.io, gh.repo, gh.env),
      ).toBe(1);
      expect(missing.err.join('\n')).toContain('tasks: T1, T2');
    },
    SLOW,
  );

  test(
    '--line leads from a line to the handoff of its PR',
    async () => {
      const gh = await shopStack();
      await gh.git(['switch', '--quiet', 'main']);
      await gh.git(['merge', '--quiet', '--squash', 'feat/9-shop-t1']);
      await gh.git(['commit', '--quiet', '-m', 'feat: cart (#1)']);
      const file = join(gh.root, 'handoff.md');
      await writeFile(file, 'Why: the cart came first.\n');
      await handoff(
        ['--write', file, '--pr', '1'],
        capture().io,
        gh.repo,
        gh.env,
      );
      const run = capture();
      expect(
        await handoff(['--line', 'cart.ts:1'], run.io, gh.repo, gh.env),
      ).toBe(0);
      const text = run.out.join('\n');
      expect(text).toContain('feat: cart (#1)');
      expect(text).toContain('Why: the cart came first.');
    },
    SLOW,
  );
});
