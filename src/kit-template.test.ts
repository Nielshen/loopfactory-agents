import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, mkdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './check/shared.ts';
import { harnessFacts } from './harness-facts.ts';
import {
  KIT_REPOSITORY,
  fetchCommit,
  fetchKitTemplate,
  kitPin,
  parseKitPin,
  readTree,
  relockKit,
  withKitTemplate,
} from './kit-template.ts';
import type { KitPin } from './kit-template.ts';
import { testTempDir } from './machine/test-temp.ts';
import { project, shape } from './shape.ts';
import { renderProject } from './stubs.ts';

const PIN: KitPin = {
  repository: 'octo/kit',
  path: 'templates/wasm-app',
  name: 'wasm-app',
  version: 'unreleased',
  commit: 'a'.repeat(40),
};

async function shaped(app: string): Promise<Map<string, string>> {
  const entry = project(app, shape('rust-wasm'));
  return renderProject(
    {
      app,
      product: {
        summary: 'An app',
        domain: 'testing',
        dataBoundary: 'public',
        owner: 'octo',
      },
      projects: [entry],
      sha: '0'.repeat(40),
      harness: await harnessFacts(),
    },
    entry,
  );
}

function copied(
  template: ReadonlyMap<string, string>,
  own: ReadonlyMap<string, string>,
  executable: readonly string[] = [],
): { files: Map<string, string>; notes: string[] } {
  const copy = withKitTemplate({
    shape: 'rust-wasm',
    app: 'greeter',
    pin: PIN,
    shaped: own,
    template: { files: template, executable },
  });
  if (typeof copy === 'string') throw new Error(copy);
  return copy;
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('the kit template over the shape', () => {
  test('the shape pins its template at a full commit', async () => {
    const pin = await kitPin('rust-wasm');
    expect(pin).toMatchObject({ path: 'templates/wasm-app', name: 'wasm-app' });
    expect(pin?.commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(await kitPin('bun-web')).toBeUndefined();
  });

  test('the template supplies the app under the new name; the shape its configs; kit.lock hashes what was copied', async () => {
    const template = await shaped('wasm-app');
    template.delete('src/assets.rs');
    template.delete('web/oxlint.config.ts');
    template.set('src/lib.rs', '//! wasm-app, from the template.\n');
    template.set(
      'deny.toml',
      (template.get('deny.toml') ?? '').replace(
        '\n]\n# product: accepted duplicates',
        '\n  { crate = "wstd", reason = "refused by the kit" },\n]\n# product: accepted duplicates',
      ),
    );
    template.set(
      'clippy.toml',
      (template.get('clippy.toml') ?? '').replace(
        'too-many-lines-threshold = 60',
        'too-many-lines-threshold = 90',
      ),
    );
    template.set('build.rs', 'fn main() {}\n');
    const own = await shaped('greeter');
    const { files, notes } = copied(template, own);
    expect(files.get('src/lib.rs')).toBe('//! greeter, from the template.\n');
    expect(files.get('Cargo.toml')).toContain('package = "greeter-api"');
    expect(files.has('src/assets.rs')).toBe(false);
    expect(files.get('web/oxlint.config.ts')).toBe(
      own.get('web/oxlint.config.ts'),
    );
    expect(files.get('deny.toml')).toContain('"wstd"');
    expect(files.get('clippy.toml')).toBe(own.get('clippy.toml'));
    expect(files.get('build.rs')).toBe(own.get('build.rs'));
    expect(notes).toEqual([
      "clippy.toml: the template's copy differs from the shape's; the shape's is used",
      "build.rs: the template's copy differs from the shape's; the shape's is used",
    ]);
    const lock = JSON.parse(files.get('kit.lock') ?? '{}') as {
      files: Record<string, string>;
    };
    expect(lock).toMatchObject({
      template: 'wasm-app',
      version: 'unreleased',
      commit: PIN.commit,
    });
    expect(lock.files['src/lib.rs']).toBe(sha(files.get('src/lib.rs') ?? ''));
    expect(lock.files['deny.toml']).toBe(sha(files.get('deny.toml') ?? ''));
    expect(Object.keys(lock.files)).not.toContain('clippy.toml');
    expect(Object.keys(lock.files)).not.toContain('web/oxlint.config.ts');
  });

  test('a template without a build script gets none; a missing member config comes from the shape', async () => {
    const template = await shaped('wasm-app');
    template.delete('build.rs');
    template.delete('crates/kit/clippy.toml');
    const { files, notes } = copied(template, await shaped('greeter'));
    expect(files.has('build.rs')).toBe(false);
    expect(files.has('crates/kit/clippy.toml')).toBe(true);
    expect(notes).toEqual([]);
  });

  test("a dependency on a package of the kit's own workspace is refused, naming it", async () => {
    const template = await shaped('wasm-app');
    template.set(
      'web/package.json',
      JSON.stringify({
        name: 'wasm-app-web',
        dependencies: { '@kit/tokens': 'workspace:*', clsx: '2.1.1' },
      }),
    );
    expect(
      withKitTemplate({
        shape: 'rust-wasm',
        app: 'greeter',
        pin: PIN,
        shaped: await shaped('greeter'),
        template: { files: template, executable: [] },
      }),
    ).toBe(
      "web/package.json: @kit/tokens@workspace:*: a package of the kit's own workspace, which does not install outside the kit; the kit must publish it or vendor it into the template",
    );
  });

  test('the copy keeps the executable bit through kit.lock and refuses a symbolic link', async () => {
    const dir = await testTempDir('kit-tree');
    await mkdir(join(dir, 'tpl', 'test'), { recursive: true });
    await writeFile(join(dir, 'tpl', 'test', 'smoke.sh'), '#!/bin/sh\n');
    await chmod(join(dir, 'tpl', 'test', 'smoke.sh'), 0o755);
    await writeFile(join(dir, 'tpl', 'README.md'), 'wasm-app\n');
    const tree = await readTree(join(dir, 'tpl'));
    if (typeof tree === 'string') throw new Error(tree);
    expect(tree.executable).toEqual(['test/smoke.sh']);
    const template = await shaped('wasm-app');
    for (const [path, text] of tree.files) template.set(path, text);
    const { files } = copied(
      template,
      await shaped('greeter'),
      tree.executable,
    );
    expect(JSON.parse(files.get('kit.lock') ?? '{}')).toMatchObject({
      executable: ['test/smoke.sh'],
    });
    const out = join(dir, 'out');
    for (const [path, text] of files) {
      await mkdir(join(out, path, '..'), { recursive: true });
      await writeFile(join(out, path), text);
    }
    await relockKit(out);
    expect((await stat(join(out, 'test', 'smoke.sh'))).mode & 0o111).not.toBe(
      0,
    );
    expect((await stat(join(out, 'README.md'))).mode & 0o111).toBe(0);
    // --into leaves out a file the lock lists: it leaves the lock.
    await rm(join(out, 'test', 'smoke.sh'));
    await relockKit(out);
    const relocked = JSON.parse(
      await Bun.file(join(out, 'kit.lock')).text(),
    ) as { files: Record<string, string>; executable?: string[] };
    expect(Object.keys(relocked.files)).toContain('README.md');
    expect(Object.keys(relocked.files)).not.toContain('test/smoke.sh');
    expect(relocked.executable).toBeUndefined();

    await symlink('README.md', join(dir, 'tpl', 'link.md'));
    expect(await readTree(join(dir, 'tpl'))).toBe(
      'link.md is a symbolic link; the copy takes regular files only',
    );
    await symlink(join(dir, 'tpl'), join(dir, 'linked'));
    expect(await readTree(join(dir, 'linked'))).toBe(
      'the template directory is a symbolic link; the copy takes regular files only',
    );
  });

  test('kit.json names a GitHub repository and a relative path inside it', () => {
    const pin = (fields: Partial<KitPin>): KitPin | undefined =>
      parseKitPin(JSON.stringify({ ...PIN, ...fields }));
    expect(pin({})).toEqual(PIN);
    expect(pin({ repository: 'octo/kit/extra' })).toBeUndefined();
    expect(pin({ repository: 'https://evil.example/x' })).toBeUndefined();
    expect(pin({ path: '../outside' })).toBeUndefined();
    expect(pin({ path: '/abs' })).toBeUndefined();
    expect(pin({ path: 'templates/./x' })).toBeUndefined();
    expect(pin({ name: 'Wasm App' })).toBeUndefined();
    expect(pin({ commit: 'abc' })).toBeUndefined();
  });
});

const NETWORK = process.env.LOOPFACTORY_NETWORK === '1';

describe('fetching the kit template', () => {
  test('only from the kit repository, and from a test only with LOOPFACTORY_NETWORK=1; neither touches the network', async () => {
    expect(await fetchKitTemplate(PIN, { network: true, env: {} })).toBe(
      `octo/kit is not the kit's repository (${KIT_REPOSITORY}); the template is fetched from there only`,
    );
    const pin = await kitPin('rust-wasm');
    if (pin === undefined) throw new Error('rust-wasm has no kit pin');
    expect(pin.repository).toBe(KIT_REPOSITORY);
    expect(await fetchKitTemplate(pin, { network: false, env: {} })).toBe(
      'the kit template is fetched only when the caller allows the network',
    );
    if (NETWORK) return;
    // The second guard: with network allowed, a test run still fetches
    // nothing. Without the preload's mark (a run outside the repo root),
    // the next calls could reach GitHub, so the test stops here instead.
    expect(Symbol.for('loopfactory.under-test') in globalThis).toBe(true);
    const before = process.env.NODE_ENV;
    try {
      for (const mode of ['test', 'development']) {
        process.env.NODE_ENV = mode;
        expect(await fetchKitTemplate(pin, { network: true, env: {} })).toBe(
          'a test fetches from the network only with LOOPFACTORY_NETWORK=1',
        );
      }
    } finally {
      if (before === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = before;
    }
  });

  test('at a full commit only, and the checked-out commit must be the pin: a branch name, a tag object or another protocol is refused', async () => {
    const dir = await testTempDir('kit-fetch');
    const repo = join(dir, 'kit');
    await mkdir(join(repo, 'templates', 'wasm-app'), { recursive: true });
    await writeFile(
      join(repo, 'templates', 'wasm-app', 'README.md'),
      'wasm-app\n',
    );
    await writeFile(join(repo, 'other.md'), 'not copied\n');
    const git = async (...args: string[]): Promise<string> => {
      const result = await exec(
        ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
        { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } },
      );
      if (result.code !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    await git('init', '-q', '-b', 'main');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'kit');
    await git('tag', '-a', 'v1', '-m', 'v1');
    const commit = await git('rev-parse', 'HEAD');
    const tag = await git('rev-parse', 'v1');
    // What a caller's environment could hold to point git elsewhere: an
    // insteadOf rewrite to a repo that does not exist, and another GIT_DIR.
    const elsewhere = join(dir, 'elsewhere');
    const hostile = {
      ...process.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.file://${join(dir, 'missing')}.insteadOf`,
      GIT_CONFIG_VALUE_0: `file://${repo}`,
      GIT_CONFIG_PARAMETERS: `'url.file://${join(dir, 'missing')}.insteadof'='file://${repo}'`,
      GIT_DIR: elsewhere,
    };
    const fetch = async (
      at: string,
      protocol: 'https' | 'file' = 'file',
    ): Promise<unknown> => {
      const got = await fetchCommit({
        url: `file://${repo}`,
        protocol,
        commit: at,
        path: 'templates/wasm-app',
        env: hostile,
      });
      return typeof got === 'string' ? got : Object.fromEntries(got.files);
    };
    expect(await fetch(commit)).toEqual({ 'README.md': 'wasm-app\n' });
    expect(await Bun.file(join(elsewhere, 'HEAD')).exists()).toBe(false);
    expect(await fetch('main')).toBe(
      'main is not a full commit; the template is fetched at a pinned commit only',
    );
    expect(await fetch(tag)).toBe(
      `the fetched commit ${commit} is not the pin ${tag}`,
    );
    expect(await fetch(commit, 'https')).toStartWith('git fetch failed:');
  });

  test.skipIf(!NETWORK)(
    'the real pin fetches, and its template is refused for its workspace dependency (LOOPFACTORY_NETWORK=1)',
    async () => {
      const pin = await kitPin('rust-wasm');
      if (pin === undefined) throw new Error('rust-wasm has no kit pin');
      const template = await fetchKitTemplate(pin, {
        network: NETWORK,
        env: process.env,
      });
      if (typeof template === 'string') throw new Error(template);
      expect(template.files.has('Cargo.toml')).toBe(true);
      const copy = withKitTemplate({
        shape: 'rust-wasm',
        app: 'greeter',
        pin,
        shaped: await shaped('greeter'),
        template,
      });
      expect(copy).toContain('@loopfactory/tokens@workspace:*');
    },
    60_000,
  );
});
