import { afterAll, describe, expect, test } from 'bun:test';
import { dirname, join } from 'node:path';
import { exec, isRecord, repoFiles } from './check/shared.ts';
import {
  HARNESS_PACKAGE,
  HARNESS_SCOPE,
  harnessFacts,
  resolveHarnessTag,
} from './harness-facts.ts';

/** A server that takes connections and never answers: a dropping network. */
const silent = Bun.listen({
  hostname: '127.0.0.1',
  port: 0,
  socket: { data: () => undefined },
});
afterAll(() => {
  silent.stop(true);
});

describe('resolveHarnessTag', () => {
  test('gives up after its time limit when GitHub does not answer', async () => {
    const harness = { ...(await harnessFacts()), version: '99.0.0' };
    const started = Date.now();
    const sha = await resolveHarnessTag(
      harness,
      {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `url.http://127.0.0.1:${silent.port}/.insteadOf`,
        GIT_CONFIG_VALUE_0: 'https://github.com/',
      },
      500,
    );
    expect(sha).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

describe('the published package', () => {
  const ROOT = join(import.meta.dir, '..');

  test('carries the name, registry and version the products pin', async () => {
    const manifest: unknown = await Bun.file(join(ROOT, 'package.json')).json();
    const facts = await harnessFacts();
    expect(manifest).toMatchObject({
      name: HARNESS_PACKAGE,
      version: facts.version,
      publishConfig: { registry: 'https://npm.pkg.github.com' },
    });
    expect(manifest).not.toHaveProperty('private');
    expect(HARNESS_SCOPE).toBe('@nielshen');
    expect(facts.registry).toBe('https://npm.pkg.github.com');
  });

  test('holds every file of the shapes', async () => {
    const packed = await exec([process.execPath, 'pm', 'pack', '--dry-run'], {
      cwd: ROOT,
    });
    // A plain .gitignore in a shape is left out by the packer: it is a .tmpl.
    const shapes = (await repoFiles(ROOT)).filter((file) =>
      file.startsWith('shapes/'),
    );
    const lines = new Set(
      packed.stdout.split('\n').map((line) => line.split(' ').at(-1) ?? ''),
    );
    expect(shapes.length).toBeGreaterThan(0);
    expect(shapes.filter((file) => !lines.has(file))).toEqual([]);
  });

  test('leaves Playwright to the repos with web acceptance: an optional peer at the version tested here', async () => {
    const manifest: unknown = await Bun.file(join(ROOT, 'package.json')).json();
    const { playwrightVersion } = await harnessFacts();
    expect(playwrightVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest).toMatchObject({
      devDependencies: { 'playwright-core': playwrightVersion },
      peerDependencies: { 'playwright-core': playwrightVersion },
      peerDependenciesMeta: { 'playwright-core': { optional: true } },
    });
    expect(manifest).not.toHaveProperty('dependencies.playwright-core');
  });

  test('holds what the command line and the exports read, and no tests, fixtures or records', async () => {
    const packed = await exec([process.execPath, 'pm', 'pack', '--dry-run'], {
      cwd: ROOT,
    });
    expect(packed.code).toBe(0);
    const files = new Set(
      [
        ...`${packed.stdout}\n${packed.stderr}`.matchAll(
          /^packed \S+ (\S+)$/gm,
        ),
      ].map((match) => match[1] ?? ''),
    );
    const manifest: unknown = await Bun.file(join(ROOT, 'package.json')).json();
    const exports =
      isRecord(manifest) && isRecord(manifest.exports) ? manifest.exports : {};
    const exported = Object.values(exports).map((path) =>
      String(path).replace(/^\.\//, ''),
    );
    expect(exported.length).toBeGreaterThan(0);
    for (const path of [
      ...exported,
      'bin/loopfactory',
      'src/cli.ts',
      '.claude-plugin/plugin.json',
      'shapes/base/package.json',
      'shapes/base/.gitignore.tmpl',
      'shapes/base/bunfig.toml.tmpl',
      'shapes/base/.github/workflows/check.yml',
      'skills/process/setup/SKILL.md',
      'agents/implementer.md',
      'hooks/hooks.json',
      'evals/package.json',
      'evals/bun.lock',
    ])
      expect(files).toContain(path);
    const unwanted = [...files].filter(
      (path) =>
        path.endsWith('.test.ts') ||
        path.includes('/fixtures/') ||
        path.startsWith('docs/') ||
        path.startsWith('skills/in-progress/') ||
        path.startsWith('evals/cases/') ||
        path === 'evals/history.jsonl',
    );
    expect(unwanted).toEqual([]);

    // The test helpers stay out too, and no packed file misses one.
    expect(files).not.toContain('src/stack/fake-gh.ts');
    expect(files).not.toContain('src/machine/test-temp.ts');
    const missing: string[] = [];
    for (const path of files) {
      if (!path.endsWith('.ts')) continue;
      const text = await Bun.file(join(ROOT, path)).text();
      for (const [, target = ''] of text.matchAll(/ from '(\.{1,2}\/[^']+)'/g))
        if (!files.has(join(dirname(path), target)))
          missing.push(`${path}: ${target}`);
    }
    expect(missing).toEqual([]);
  }, 30_000);
});
