import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import type { ProjectConfig } from '../harness-config.ts';
import {
  agentPullRequest,
  fixToolchains,
  partsOf,
  runToolchains,
} from './runner.ts';
import type { ToolchainPart, ToolchainRequest } from './runner.ts';
import type { Step, Toolchain } from './toolchain.ts';

const CACHED = 'passed before on these files (--no-cache runs it)';
const EVERY_GATE: Step = {
  name: 'all',
  gates: [
    'format',
    'lint',
    'build',
    'test',
    'unused',
    'advisories',
    'licences',
    'sources',
  ],
  command: ['true'],
  cacheable: false,
  when: 'check',
};
const APP: ProjectConfig = { name: 'app', path: '.', stages: {} };

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `lf-test-${prefix}`));
  made.push(dir);
  return dir;
}

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function repo(): Promise<string> {
  const root = await temp('runner-');
  await git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'a.txt'), 'a\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

function toolchain(steps: readonly Step[]): Toolchain {
  return {
    id: 'cargo',
    markers: [],
    affects: [],
    configs: [],
    tools: [],
    steps: () => steps,
    fixes: () => [],
  };
}

function shell(name: string, script: string, extra: Partial<Step> = {}): Step {
  return {
    name,
    gates: ['test'],
    command: ['sh', '-c', script],
    cacheable: false,
    when: 'check',
    ...extra,
  };
}

function request(
  steps: readonly Step[],
  extra: Partial<ToolchainRequest> = {},
): ToolchainRequest {
  return {
    projects: [APP],
    lint: 'error',
    include: () => true,
    cache: false,
    ci: false,
    offline: false,
    env: process.env,
    toolchainsOf: () => [toolchain([EVERY_GATE, ...steps])],
    ...extra,
  };
}

describe('runToolchains', () => {
  test('a project whose toolchain misses a required gate is red', async () => {
    const root = await repo();
    const results = await runToolchains(root, {
      ...request([]),
      toolchainsOf: () => [
        toolchain([{ ...EVERY_GATE, gates: ['format', 'lint', 'build'] }]),
      ],
    });
    expect(results[0]).toEqual({
      name: 'app:cargo',
      code: 1,
      output:
        'the cargo toolchain has no step for the required gates: test, unused, advisories, licences, sources',
    });
  });

  test('nothing runs for a project without a toolchain', async () => {
    const root = await repo();
    expect(
      await runToolchains(root, { ...request([]), toolchainsOf: () => [] }),
    ).toEqual([]);
  });

  test('steps of one lane run one after another; other steps run beside them', async () => {
    const root = await repo();
    const log = join(await temp('lanes-'), 'log');
    const step = (name: string, lane?: string): Step =>
      shell(
        name,
        `echo ${name}-start >> '${log}'; sleep 0.4; echo ${name}-end >> '${log}'`,
        lane === undefined ? {} : { lane },
      );
    const results = await runToolchains(
      root,
      request([step('a', 'target'), step('b', 'target'), step('c')]),
    );
    expect(results.map((result) => result.code)).toEqual([0, 0, 0, 0]);
    const order = (await readFile(log, 'utf8')).trim().split('\n');
    expect(order.indexOf('a-end')).toBeLessThan(order.indexOf('b-start'));
    expect(order.indexOf('c-start')).toBeLessThan(order.indexOf('a-end'));
  });

  test('a CI step runs only in a CI run; a step runs when a part of one of its gates is asked for', async () => {
    const root = await repo();
    const steps = [
      shell('coverage', 'true', { gates: ['coverage'], when: 'ci' }),
      shell('fmt', 'true', { gates: ['format'] }),
      shell('component', 'true', { gates: ['artifact'] }),
    ];
    const names = async (extra: Partial<ToolchainRequest>): Promise<string[]> =>
      (await runToolchains(root, request(steps, extra))).map(
        (result) => result.name,
      );
    expect(await names({})).toEqual(['app:all', 'app:fmt', 'app:component']);
    expect(await names({ ci: true })).toContain('app:coverage');
    const only =
      (...parts: ToolchainPart[]) =>
      (part: ToolchainPart): boolean =>
        parts.includes(part);
    expect(await names({ include: only('artifact') })).toEqual([
      'app:component',
    ]);
    expect(await names({ include: only('rules') })).toEqual(['app:all']);
  });

  test('a cacheable pass is not run again on the same files and keeps the output it shows', async () => {
    const root = await repo();
    const counter = join(await temp('count-'), 'runs');
    const steps = [
      shell('lint', `echo x >> '${counter}'; echo finding`, {
        cacheable: true,
        showOutput: true,
      }),
      shell('deny', `echo y >> '${counter}'`),
    ];
    await runToolchains(root, request(steps, { cache: true }));
    const warm = await runToolchains(root, request(steps, { cache: true }));
    const lint = warm.find((result) => result.name === 'app:lint');
    expect(lint?.notes).toEqual([CACHED]);
    expect(lint?.output).toBe('finding\n');
    expect(lint?.showOutput).toBe(true);
    expect(
      (await readFile(counter, 'utf8')).trim().split('\n').toSorted(),
    ).toEqual(['x', 'y', 'y']);
    await writeFile(join(root, 'a.txt'), 'changed\n');
    await runToolchains(root, request(steps, { cache: true }));
    expect((await readFile(counter, 'utf8')).match(/x/gu)?.length).toBe(2);
  });

  test('the lint level and the environment are part of the cache key', async () => {
    const root = await repo();
    const counter = join(await temp('count-'), 'runs');
    const at = (level: string): Step =>
      shell('clippy', `echo x >> '${counter}'`, {
        cacheable: true,
        env: { LEVEL: level },
      });
    await runToolchains(root, request([at('warn')], { cache: true }));
    await runToolchains(root, request([at('error')], { cache: true }));
    await runToolchains(root, request([at('warn')], { cache: true }));
    expect((await readFile(counter, 'utf8')).trim().split('\n')).toEqual([
      'x',
      'x',
    ]);
  });

  test('stdout must equal the committed snapshot; a difference shows both sides', async () => {
    const root = await repo();
    await writeFile(join(root, 'world.wit'), 'world root {\n}\n');
    const wit = (text: string): Step =>
      shell('wit', `printf '${text}'`, {
        gates: ['artifact'],
        stdoutEquals: 'world.wit',
      });
    const [, same] = await runToolchains(
      root,
      request([wit('world root {\\n}\\n')]),
    );
    expect(same?.code).toBe(0);
    const [, changed] = await runToolchains(
      root,
      request([wit('world root {\\n  import clock;\\n}\\n')]),
    );
    expect(changed?.code).toBe(1);
    expect(changed?.output).toContain('+   import clock;');
    const [, missing] = await runToolchains(
      root,
      request([{ ...wit('x'), stdoutEquals: 'none.wit' }]),
    );
    expect(missing?.output).toContain('no snapshot none.wit');
  });

  test('a size budget is checked after a pass, and the size printed with its change', async () => {
    const root = await repo();
    const build = (bytes: number, maxBytes: number): Step =>
      shell('component', `head -c ${bytes} /dev/zero > app.wasm`, {
        gates: ['artifact'],
        sizeBudget: { path: 'app.wasm', maxBytes },
      });
    const run = async (step: Step) =>
      (await runToolchains(root, request([step], { cache: true })))[1];
    expect((await run(build(1000, 2000)))?.notes).toEqual([
      'app.wasm: 1,000 bytes of 2,000',
    ]);
    expect((await run(build(1200, 2000)))?.notes).toEqual([
      'app.wasm: 1,200 bytes of 2,000, +200 since the last run',
    ]);
    const over = await run(build(3000, 2000));
    expect(over?.code).toBe(1);
    expect(over?.output).toBe(
      'app.wasm is 3,000 bytes, over its budget of 2,000',
    );
    const missing = await run({
      ...build(0, 10),
      command: ['true'],
      sizeBudget: { path: 'none.wasm', maxBytes: 10 },
    });
    expect(missing?.output).toContain('none.wasm was not built');
  });
});

describe('fixToolchains', () => {
  test("check --fix runs each toolchain's fixes in its project directory", async () => {
    const root = await repo();
    await fixToolchains(root, {
      projects: [APP],
      lint: 'error',
      env: process.env,
      toolchainsOf: () => [
        {
          ...toolchain([]),
          fixes: () => [shell('fmt', 'echo fixed > fixed.txt')],
        },
      ],
    });
    expect(await readFile(join(root, 'fixed.txt'), 'utf8')).toBe('fixed\n');
  });
});

describe('partsOf', () => {
  test('gates map to the parts of check', () => {
    const parts = (gates: Step['gates']): string[] =>
      partsOf({ ...EVERY_GATE, gates });
    expect(parts(['lint', 'build'])).toEqual(['lint', 'types']);
    expect(parts(['test', 'docs', 'coverage', 'mutation'])).toEqual(['tests']);
    expect(parts(['unused', 'advisories', 'licences', 'sources'])).toEqual([
      'rules',
    ]);
    expect(parts(['format'])).toEqual(['format']);
    expect(parts(['artifact'])).toEqual(['artifact']);
  });
});

describe('agentPullRequest', () => {
  test("CI on a pull request whose commits carry a Claude-Session trailer is an agent's", async () => {
    const root = await repo();
    await writeFile(join(root, 'b.txt'), 'b\n');
    await git(root, 'add', '.');
    await git(
      root,
      'commit',
      '-q',
      '-m',
      'feat: b\n\nClaude-Session: https://example.com/session',
    );
    const ci = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request' };
    expect(await agentPullRequest(root, ci)).toBe(true);
    expect(await agentPullRequest(root, {})).toBe(false);
    await writeFile(join(root, 'c.txt'), 'c\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'feat: c');
    expect(await agentPullRequest(root, ci)).toBe(false);
  });
});
