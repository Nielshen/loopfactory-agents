import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_FILE_SIZE } from './check/file-size.ts';
import { checkPrBody } from './check/pr-body.ts';
import { DEFAULT_BODY_RULES } from './handoff/body-check.ts';
import {
  DEFAULT_CHECK,
  DEFAULT_PUBLIC_FIXTURES,
  parseHarnessConfig,
  readHarnessConfig,
} from './harness-config.ts';
import { testTempDir } from './machine/test-temp.ts';

async function tempDir(): Promise<string> {
  const dir = await testTempDir('config-');
  return dir;
}

describe('harness config', () => {
  test('check: shards, parallel tests and test inputs, each checked', () => {
    const product = {
      summary: 'x',
      domain: 'x',
      dataBoundary: 'x',
      owner: 'o',
    };
    expect(parseHarnessConfig({ product }).check).toEqual(DEFAULT_CHECK);
    expect(
      parseHarnessConfig({
        check: {
          testShards: 3,
          parallelTests: false,
          testInputs: [{ tests: ['test/a.test.ts'], paths: ['jobs/**'] }],
          lint: 'warn',
        },
      }).check,
    ).toEqual({
      testShards: 3,
      parallelTests: false,
      testInputs: [{ tests: ['test/a.test.ts'], paths: ['jobs/**'] }],
      lint: 'warn',
    });
    expect(DEFAULT_CHECK.lint).toBe('error');
    for (const check of [
      'all',
      { testShards: 0 },
      { testShards: 1.5 },
      { testShards: 17 },
      { parallelTests: 'yes' },
      { testInputs: {} },
      { testInputs: [{ tests: [], paths: [] }] },
      { testInputs: [{ tests: ['a'], paths: 'b' }] },
      { lint: 'off' },
      { lint: true },
    ])
      expect(() => parseHarnessConfig({ check })).toThrow('check');
  });

  test('defaults without a file, and the keys from one', async () => {
    const empty = await readHarnessConfig(await tempDir());
    expect(empty).toEqual({
      prBody: DEFAULT_BODY_RULES,
      projects: undefined,
      agent: undefined,
      sweepDisposable: [],
      trustedAccounts: [],
      allowInternalRanges: false,
      publicFixtures: [],
      check: DEFAULT_CHECK,
      copies: [],
      fileSize: DEFAULT_FILE_SIZE,
      generated: [],
      interfaces: [],
      rust: { layers: undefined },
    });
    const dir = await tempDir();
    await writeFile(
      join(dir, 'harness.config.ts'),
      `export default {
  prBody: { headings: ['Summary', 'Risk'], handoff: true },
  projects: [{ name: 'web', path: 'apps/web/', stages: { e2e: ['bun', 'run', 'e2e'] } }],
  agent: { name: 'bot', email: 'bot@example.invalid' },
  sweep: { disposable: ['.turbo'] },
  trustedAccounts: [4242],
};
`,
    );
    const config = await readHarnessConfig(dir);
    expect(config.prBody).toEqual({
      headings: ['Summary', 'Risk'],
      handoff: true,
    });
    expect(config.projects).toEqual([
      { name: 'web', path: 'apps/web', stages: { e2e: ['bun', 'run', 'e2e'] } },
    ]);
    expect(config.agent?.name).toBe('bot');
    expect(config.sweepDisposable).toEqual(['.turbo']);
    expect(config.trustedAccounts).toEqual([4242]);
  });

  test('internal ranges pass by default only on an internal data boundary', () => {
    const product = (dataBoundary: string): unknown => ({
      product: { summary: 'x', domain: 'x', dataBoundary, owner: 'octo' },
    });
    expect(parseHarnessConfig(product('internal')).allowInternalRanges).toBe(
      true,
    );
    expect(parseHarnessConfig(product('public')).allowInternalRanges).toBe(
      false,
    );
    expect(
      parseHarnessConfig({
        ...(product('internal') as object),
        private: { allowInternalRanges: false },
      }).allowInternalRanges,
    ).toBe(false);
    expect(
      parseHarnessConfig({ private: { allowInternalRanges: true } })
        .allowInternalRanges,
    ).toBe(true);
    expect(() =>
      parseHarnessConfig({ private: { allowInternalRanges: 'yes' } }),
    ).toThrow('private.allowInternalRanges must be true or false');
  });

  test('copies takes paths or globs on both sides, regions off by default', () => {
    expect(
      parseHarnessConfig({
        copies: [
          { source: 'a/kit/**', copy: 'b/kit/**' },
          { source: 'a/x.ts', copy: 'b/x.ts', regions: true },
        ],
      }).copies,
    ).toEqual([
      { source: 'a/kit/**', copy: 'b/kit/**', regions: false },
      { source: 'a/x.ts', copy: 'b/x.ts', regions: true },
    ]);
    for (const copies of [
      'a',
      [{ source: 'a' }],
      [{ source: 'a', copy: 'a' }],
      [{ source: '/abs', copy: 'b' }],
      [{ source: '../a', copy: 'b' }],
      [{ source: 'a/../b', copy: 'c' }],
      [{ source: './a', copy: 'b' }],
      [{ source: 'a//b', copy: 'c' }],
      [{ source: String.raw`a\b`, copy: 'c' }],
      [{ source: '**/../x', copy: 'b/**' }],
      [{ source: 'a/**', copy: 'b' }],
      [{ source: 'a', copy: 'b', regions: 'yes' }],
    ])
      expect(() => parseHarnessConfig({ copies })).toThrow('copies');
  });

  test('generated takes a path, sources and a command; it never regenerates by default', () => {
    expect(
      parseHarnessConfig({
        generated: [
          {
            path: 'web/src/api/gen',
            from: ['crates/api/**', 'crates/api/tests/generate.rs'],
            command: ['cargo', 'test', '--test', 'generate'],
          },
          {
            path: 'gen',
            from: ['src'],
            command: ['make'],
            cwd: 'tools',
            regenerate: 'changed',
          },
        ],
      }).generated,
    ).toEqual([
      {
        path: 'web/src/api/gen',
        from: ['crates/api/**', 'crates/api/tests/generate.rs'],
        command: ['cargo', 'test', '--test', 'generate'],
        regenerate: 'never',
      },
      {
        path: 'gen',
        from: ['src'],
        command: ['make'],
        cwd: 'tools',
        regenerate: 'changed',
      },
    ]);
    const ok = { path: 'gen', from: ['src'], command: ['make'] };
    for (const generated of [
      'gen',
      [{ path: 'gen' }],
      [{ ...ok, path: '/abs' }],
      [{ ...ok, path: 'gen/' }],
      [{ ...ok, from: [] }],
      [{ ...ok, from: ['../src'] }],
      [{ ...ok, command: [] }],
      [{ ...ok, command: 'make' }],
      [{ ...ok, regenerate: 'ci' }],
      [{ ...ok, cwd: '../x' }],
    ])
      expect(() => parseHarnessConfig({ generated })).toThrow('generated');
  });

  test('interfaces takes a snapshot file and one of four kinds', () => {
    const interfaces = [
      { snapshot: 'routes.snapshot.json', kind: 'routes' },
      { snapshot: 'test/component.wit.snapshot', kind: 'wit' },
      { snapshot: 'protocol/v1/ops.v1.json', kind: 'ops' },
      { snapshot: 'packages/ui/exports.json', kind: 'exports' },
    ] as const;
    expect(parseHarnessConfig({ interfaces }).interfaces).toEqual(interfaces);
    expect(
      parseHarnessConfig({
        interfaces: [{ snapshot: 'a.wit', kind: 'wit', version: '1' }],
      }).interfaces,
    ).toEqual([{ snapshot: 'a.wit', kind: 'wit', version: '1' }]);
    for (const bad of [
      'x',
      [{ snapshot: 'a.json' }],
      [{ snapshot: 'a.json', kind: 'graphql' }],
      [{ snapshot: '../a.json', kind: 'routes' }],
      [{ snapshot: 'a.wit', kind: 'wit', version: 1 }],
      [{ snapshot: 'a.wit', kind: 'wit', version: ' ' }],
    ])
      expect(() => parseHarnessConfig({ interfaces: bad })).toThrow(
        'interfaces',
      );
  });

  test('public fixtures: defaults on a public boundary, globs to opt in, an error elsewhere', () => {
    const product = (dataBoundary: string): Record<string, unknown> => ({
      product: { summary: 'x', domain: 'x', dataBoundary, owner: 'octo' },
    });
    expect(parseHarnessConfig(product('public')).publicFixtures).toEqual(
      DEFAULT_PUBLIC_FIXTURES,
    );
    expect(parseHarnessConfig(product('internal')).publicFixtures).toEqual([]);
    expect(parseHarnessConfig({}).publicFixtures).toEqual([]);
    expect(
      parseHarnessConfig({ ...product('public'), publicFixtures: [] })
        .publicFixtures,
    ).toEqual([]);
    expect(
      parseHarnessConfig({ publicFixtures: ['test/data/**'] }).publicFixtures,
    ).toEqual(['test/data/**']);
    expect(() =>
      parseHarnessConfig({ ...product('internal'), publicFixtures: ['x/**'] }),
    ).toThrow('publicFixtures must be left out on the internal data boundary');
    for (const publicFixtures of ['x/**', [1], ['']])
      expect(() => parseHarnessConfig({ publicFixtures })).toThrow(
        'publicFixtures must be a list of globs',
      );
  });

  test('file size: Rust 600 by default, a whole number per known language', () => {
    expect(parseHarnessConfig({}).fileSize).toEqual({ rust: 600 });
    expect(parseHarnessConfig({ fileSize: { rust: 400 } }).fileSize).toEqual({
      rust: 400,
    });
    expect(() => parseHarnessConfig({ fileSize: { go: 500 } })).toThrow(
      'fileSize.go must be left out: the rule knows rust',
    );
    for (const fileSize of ['600', { rust: 0 }, { rust: 1.5 }, { rust: '600' }])
      expect(() => parseHarnessConfig({ fileSize })).toThrow('fileSize');
  });

  test('rust.layers: a row of package names per crate, pure off by default', () => {
    expect(parseHarnessConfig({}).rust).toEqual({ layers: undefined });
    expect(parseHarnessConfig({ rust: { other: 1 } }).rust).toEqual({
      layers: undefined,
    });
    expect(
      parseHarnessConfig({
        rust: {
          layers: {
            domain: { deps: ['serde'], pure: true },
            app: { deps: [] },
          },
        },
      }).rust.layers,
    ).toEqual({
      domain: { deps: ['serde'], pure: true },
      app: { deps: [], pure: false },
    });
    for (const rust of [
      'x',
      { layers: [] },
      { layers: { a: ['serde'] } },
      { layers: { a: { deps: 'serde' } } },
      { layers: { a: { deps: [], pure: 'yes' } } },
    ])
      expect(() => parseHarnessConfig({ rust })).toThrow('rust');
  });

  test("a project's artifacts carry their budget and an optional snapshot", () => {
    const artifacts = [
      { path: 'a.wasm', maxBytes: 10, interfaceSnapshot: 'wit/a.wit' },
      { path: 'b.wasm', maxBytes: 20 },
    ];
    expect(
      parseHarnessConfig({ projects: [{ name: 'x', path: '.', artifacts }] })
        .projects,
    ).toEqual([{ name: 'x', path: '.', stages: {}, artifacts }]);
  });

  test('a key of the wrong shape is an error', () => {
    expect(() => parseHarnessConfig({ prBody: { handoff: 'yes' } })).toThrow(
      'prBody.handoff must be true or false',
    );
    expect(() => parseHarnessConfig({ projects: [{ name: 'x' }] })).toThrow(
      'projects[0] must be',
    );
    expect(() =>
      parseHarnessConfig({
        projects: [{ name: 'x', path: '.', stages: { a: [] } }],
      }),
    ).toThrow('projects[0].stages.a');
    for (const artifacts of [
      'x',
      [{ path: 'a.wasm' }],
      [{ path: 'a.wasm', maxBytes: 0 }],
      [{ path: 'a.wasm', maxBytes: 10, interfaceSnapshot: 3 }],
    ])
      expect(() =>
        parseHarnessConfig({
          projects: [{ name: 'x', path: '.', artifacts }],
        }),
      ).toThrow('projects[0].artifacts');
    for (const trustedAccounts of ['octo', [''], ['octo'], [0], [1.5], [-3]])
      expect(() => parseHarnessConfig({ trustedAccounts })).toThrow(
        'trustedAccounts must be a list of GitHub user IDs',
      );
  });
});

describe('pr-body rule', () => {
  test('checks the body from the event or a file, skips without one', async () => {
    const dir = await tempDir();
    const event = join(dir, 'event.json');
    await writeFile(
      event,
      JSON.stringify({ pull_request: { body: '## Summary\n\nx\n' } }),
    );
    const ci = await checkPrBody(dir, DEFAULT_BODY_RULES, {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_PATH: event,
    });
    expect(ci.findings.map((finding) => finding.message)).toEqual([
      'the body has no "## Findings" (or "###") section, required by `prBody.headings` in harness.config.ts; `loopfactory handoff --init <file>` writes a skeleton',
      'the body has no handoff section: write it with `loopfactory handoff --write <file>`',
    ]);
    const file = join(dir, 'body.md');
    const lean =
      '## Summary\n\nx\n\n### Findings\n\nNone.\n\n<!-- handoff:start -->\nState: open.\n<!-- handoff:end -->\n';
    await writeFile(file, lean);
    expect(
      (
        await checkPrBody(dir, DEFAULT_BODY_RULES, {
          LOOPFACTORY_PR_BODY_FILE: file,
        })
      ).findings.map((finding) => finding.message),
    ).toEqual([
      'the handoff section has no "Friction:" line: write "Friction: none", or a short lesson draft of what cost extra rounds (the same failure twice, a wrong or missing instruction, a failing tool, a hook denial, an owner correction) with an evidence link',
    ]);
    await writeFile(
      file,
      lean.replace('State: open.\n', 'State: open.\nFriction: none\n'),
    );
    expect(
      (
        await checkPrBody(dir, DEFAULT_BODY_RULES, {
          LOOPFACTORY_PR_BODY_FILE: file,
        })
      ).findings,
    ).toEqual([]);
    const none = await checkPrBody(dir, DEFAULT_BODY_RULES, {
      GITHUB_ACTIONS: 'true',
    });
    expect(none.notices).toEqual(['no pull request body: skipped']);
  });
  test('a lesson without a rule is red at error and in an agent run, a warning at warn', async () => {
    const dir = await tempDir();
    const file = join(dir, 'body.md');
    await writeFile(
      file,
      '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\nState: open.\nFriction: none\nLesson: x leaks\n<!-- handoff:end -->\n',
    );
    const warn = { ...DEFAULT_BODY_RULES, lessons: 'warn' as const };
    const env = { LOOPFACTORY_PR_BODY_FILE: file };
    const red = await checkPrBody(dir, DEFAULT_BODY_RULES, env);
    expect(red.findings).toHaveLength(1);
    expect(red.findings[0]?.message).toStartWith('the lesson "x leaks"');
    const lenient = await checkPrBody(dir, warn, env);
    expect(lenient.findings).toEqual([]);
    expect(lenient.notices).toHaveLength(1);
    expect(lenient.notices[0]).toStartWith('warning: the lesson "x leaks"');
    const agent = await checkPrBody(dir, warn, { ...env, CLAUDECODE: '1' });
    expect(agent.findings).toHaveLength(1);
  });

  test('check.lint warn carries over to the lessons of the PR body', () => {
    expect(parseHarnessConfig({ check: { lint: 'warn' } }).prBody).toEqual({
      ...DEFAULT_BODY_RULES,
      lessons: 'warn',
    });
    expect(parseHarnessConfig({}).prBody).toEqual(DEFAULT_BODY_RULES);
  });
});
