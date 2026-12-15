import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './check/shared.ts';
import { evalCommand, parseEvalArgs, selectCases, summary } from './eval.ts';
import { readHistory } from './eval/records.ts';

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

async function addCase(root: string, name: string, tags: string) {
  const dir = `evals/cases/${name}`;
  await put(
    root,
    `${dir}/case.yaml`,
    `name: ${name}\ntags: [${tags}]\nmax_turns: 5\nallowed_tools: [Bash]\n`,
  );
  await put(root, `${dir}/prompt.md`, 'Do it.\n');
  await put(root, `${dir}/fixture.sh`, 'true\n');
  await put(root, `${dir}/checks/ok.ts`, 'process.exit(0);\n');
}

describe('parseEvalArgs', () => {
  test('reads the phase, the options and the selectors', () => {
    expect(
      parseEvalArgs(['red', '--runs', '2', '--model', 'm', 'a', 'skill:x']),
    ).toEqual({
      phase: 'red',
      all: false,
      changed: false,
      dryRun: false,
      runs: 2,
      model: 'm',
      selectors: ['a', 'skill:x'],
    });
    expect(parseEvalArgs(['green', '--changed'])?.model).toBe(
      'claude-opus-5-5',
    );
  });

  test('rejects a missing phase, selector or option value', () => {
    expect(parseEvalArgs([])).toBeUndefined();
    expect(parseEvalArgs(['blue', 'a'])).toBeUndefined();
    expect(parseEvalArgs(['red'])).toBeUndefined();
    expect(parseEvalArgs(['red', '--runs', '0', 'a'])).toBeUndefined();
    expect(parseEvalArgs(['red', '--bogus', 'a'])).toBeUndefined();
    expect(parseEvalArgs(['ablation', '--changed'])).toBeUndefined();
    expect(parseEvalArgs(['red', '--changed', '--all'])).toBeUndefined();
  });

  test('--all needs no selector', () => {
    expect(parseEvalArgs(['ablation', '--all'])?.all).toBe(true);
  });

  test('--all takes the whole suite and nothing beside it', () => {
    expect(parseEvalArgs(['green', '--all'])).toMatchObject({
      phase: 'green',
      all: true,
      selectors: [],
    });
    expect(parseEvalArgs(['green', '--all', 'a'])).toBeUndefined();
    expect(parseEvalArgs(['green', '--all', '--changed'])).toBeUndefined();
  });
});

describe('selectCases', () => {
  test('selects by name, by tag and by changed skill or agent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'eval-select-'));
    await git(root, 'init', '-q', '-b', 'main');
    await put(root, 'skills/alpha/SKILL.md', 'alpha\n');
    await put(root, 'agents/reviewer.md', 'review\n');
    await addCase(root, 'one', 'skill:alpha');
    await addCase(root, 'two', 'agent:reviewer, insurance');
    await addCase(root, 'three', 'lesson:other');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'init');
    const base = await git(root, 'rev-parse', 'HEAD');
    const select = async (selectors: string[], changed = false) =>
      selectCases(root, { selectors, changed }, base);
    expect(await select(['three'])).toEqual(['three']);
    expect(
      await selectCases(
        root,
        { selectors: [], changed: false, all: true },
        base,
      ),
    ).toEqual(['one', 'three', 'two']);
    expect(await select(['insurance'])).toEqual(['two']);
    expect(await select([], true)).toEqual([]);
    await put(root, 'agents/reviewer.md', 'review harder\n');
    expect(await select([], true)).toEqual(['two']);
    await put(root, 'skills/alpha/scripts/new.sh', 'new\n');
    expect(await select(['three'], true)).toEqual(['one', 'three', 'two']);
    expect(
      await select(['nothing']).catch((error: unknown) => String(error)),
    ).toContain('no case and no tag');
    expect(
      await selectCases(
        root,
        { selectors: [], changed: false, all: true },
        base,
      ),
    ).toEqual(['one', 'three', 'two']);
  });
});

describe('summary', () => {
  test('names the verdict, both arms, the delta and the usage', () => {
    const run = { pass: true, failed: [], tokens: 1000, cost_usd: 0.5 };
    const line = summary({
      phase: 'red',
      case: 'c',
      targets: [],
      commit: 'abc',
      text_hash: 't',
      case_hash: 'h',
      model: 'm',
      runner: 'r',
      date: 'd',
      verdict: 'counter-check',
      runs: [run, run, run],
      without: [run, run, { ...run, pass: false }],
      delta: 1 / 3,
    });
    expect(line).toContain('red -> counter-check');
    expect(line).toContain('with 3/3, without 2/3');
    expect(line).toContain('6 runs, 6000 tokens, about 3.00 USD');
  });
});

/** A repo whose runner is a stub that passes every run, so `eval` records without a live run. */
async function stubRunnerRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'eval-stub-'));
  await git(root, 'init', '-q', '-b', 'main');
  await put(root, '.gitignore', 'node_modules/\n');
  await put(root, '.claude-plugin/plugin.json', '{ "name": "demo" }\n');
  await put(root, 'skills/alpha/SKILL.md', 'alpha\n');
  await addCase(root, 'one', 'skill:alpha');
  const pinned = {
    promptfoo: '1.0.0',
    '@anthropic-ai/claude-agent-sdk': '1.0.0',
  };
  await put(
    root,
    'evals/package.json',
    JSON.stringify({ dependencies: pinned }),
  );
  for (const [name, version] of Object.entries(pinned))
    await put(
      root,
      `evals/node_modules/${name}/package.json`,
      JSON.stringify({ version }),
    );
  await put(
    root,
    'evals/lib/run.ts',
    "const pass = { arm: 'with', pass: true, failed: [] };\nawait Bun.write(process.argv[3] ?? '', JSON.stringify([pass, pass, pass]));\n",
  );
  await put(root, 'evals/history.jsonl', '');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('evalCommand records', () => {
  const quiet = { log: () => undefined, error: () => undefined };

  test('a run on committed inputs is clean and carries the inputs hash', async () => {
    const root = await stubRunnerRepo();
    expect(await evalCommand(['green', 'one'], quiet, root, {})).toBe(0);
    const [record] = await readHistory(root);
    expect(record?.dirty).toBeUndefined();
    expect(record?.inputs_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('a run with an uncommitted file under evals/lib/ is dirty', async () => {
    const root = await stubRunnerRepo();
    await put(root, 'evals/lib/extra.ts', 'export {};\n');
    expect(await evalCommand(['green', 'one'], quiet, root, {})).toBe(0);
    const [record] = await readHistory(root);
    expect(record?.dirty).toBe(true);
  });

  test('`with` loads an opt-in plugin beside the root only for a case tagged with its skills', async () => {
    const root = await stubRunnerRepo();
    await put(
      root,
      '.claude-plugin/marketplace.json',
      JSON.stringify({
        name: 'demo',
        plugins: [
          { name: 'demo', source: './' },
          { name: 'demo-startup', source: './plugins/startup' },
        ],
      }),
    );
    await put(
      root,
      'plugins/startup/.claude-plugin/plugin.json',
      '{ "name": "demo-startup" }\n',
    );
    await put(root, 'plugins/startup/skills/offer/SKILL.md', 'offer\n');
    await addCase(root, 'two', 'skill:offer');
    // The stub records, for each plugin the `with` arm loads, whether its manifest was copied.
    await put(
      root,
      'evals/lib/run.ts',
      [
        "import { existsSync } from 'node:fs';",
        "const config = JSON.parse(await Bun.file(process.argv[2] ?? '').text());",
        'const paths = config.providers[0].config.plugins.map((p) => p.path);',
        "const plugins = paths.map((path) => !existsSync(`${path}/.claude-plugin/plugin.json`) ? 'no manifest' : path === paths[0] ? 'root' : path.slice(paths[0].length + 1));",
        'await Bun.write(`../seen-${config.tests[0].description}.json`, JSON.stringify(plugins));',
        "const pass = { arm: 'with', pass: true, failed: [] };",
        "await Bun.write(process.argv[3] ?? '', JSON.stringify([pass, pass, pass]));",
        '',
      ].join('\n'),
    );
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'startup');
    expect(await evalCommand(['green', 'one', 'two'], quiet, root, {})).toBe(0);
    expect(await Bun.file(join(root, 'seen-one.json')).json()).toEqual([
      'root',
    ]);
    expect(await Bun.file(join(root, 'seen-two.json')).json()).toEqual([
      'root',
      'plugins/startup',
    ]);
  });
});
