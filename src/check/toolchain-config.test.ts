import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SHAPES_DIR } from '../harness-facts.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { exec } from './shared.ts';
import {
  checkToolchainConfig,
  configDrift,
  productLists,
  shapeFile,
} from './toolchain-config.ts';

const DENY = join(SHAPES_DIR, 'rust-wasm', 'project', 'deny.toml.tmpl');

describe('productLists', () => {
  test("the shape's deny.toml marks the lists the product fills", async () => {
    expect(productLists(await readFile(DENY, 'utf8'))).toEqual([
      'advisories.db-urls',
      'bans.skip',
      'bans.build.allow-build-scripts',
    ]);
  });
});

describe("the shape's lists a product may lengthen", () => {
  test('deny.toml bans the HTTP frame and the bindings outside the component crate, by its name', async () => {
    const rendered = Bun.TOML.parse(
      (await shapeFile('rust-wasm', 'deny.toml', 'status')) ?? '',
    ) as { bans: { deny: { crate: string; wrappers: string[] }[] } };
    expect(
      rendered.bans.deny.map((entry) => [entry.crate, entry.wrappers]),
    ).toEqual([
      ['wstd', ['status']],
      ['wasi', ['status', 'getrandom']],
      ['wasip2', ['status', 'getrandom', 'wstd']],
      ['wasip3', ['status', 'getrandom', 'wstd']],
      ['wit-bindgen', ['status', 'wasi', 'wasip2', 'wasip3']],
      ['wit-bindgen-rt', ['status', 'wasi', 'wit-bindgen']],
      ['wit-bindgen-rust-macro', ['status', 'wit-bindgen']],
      ['axum', ['status']],
      ['axum-core', ['status', 'axum']],
      ['hyper', ['status', 'axum']],
      ['http-body', ['status', 'axum', 'axum-core', 'http-body-util', 'hyper']],
      ['http-body-util', ['status', 'axum', 'axum-core']],
      ['tower', ['status', 'axum']],
      ['tower-layer', ['status', 'axum', 'axum-core', 'tower']],
      ['tower-service', ['status', 'axum', 'axum-core', 'tower']],
    ]);
  });

  test("each member's clippy.toml holds the root's settings and lists, and adds its own", async () => {
    const parse = async (path: string): Promise<Record<string, unknown>> =>
      Bun.TOML.parse(
        (await shapeFile('rust-wasm', path, 'app')) ?? '',
      ) as Record<string, unknown>;
    const types = 'disallowed-types';
    const paths = (config: Record<string, unknown>): string[] => {
      const list = config[types];
      return Array.isArray(list)
        ? list.map((entry: { path: string }) => entry.path)
        : [];
    };
    const root = await parse('clippy.toml');
    const added = {
      domain: 'std::collections::HashMap',
      api: 'std::collections::HashMap',
      kit: 'std::rc::Rc',
    };
    for (const [crate, type] of Object.entries(added)) {
      const member = await parse(`crates/${crate}/clippy.toml`);
      for (const [key, value] of Object.entries(root))
        if (key !== types) expect(member[key]).toEqual(value);
      const shared = paths(root).filter(
        (path) => !['std::rc::Rc', 'std::cell::RefCell'].includes(path),
      );
      for (const path of [...shared, type])
        expect(paths(member)).toContain(path);
    }
    expect(paths(root)).toContain('std::rc::Rc');
    expect(paths(root)).not.toContain('std::collections::HashMap');
    expect(paths(await parse('crates/domain/clippy.toml'))).not.toContain(
      'std::rc::Rc',
    );
  });
});

describe('configDrift', () => {
  const shaped = [
    '[licenses]',
    'allow = ["MIT", "Apache-2.0"]',
    'confidence-threshold = 0.93',
    '',
    '[bans]',
    'deny = [{ crate = "axum", wrappers = ["app"] }]',
    '# product: accepted duplicates',
    'skip = []',
    'wildcards = "deny"',
    '',
  ].join('\n');
  const drift = (own: string): string[] =>
    configDrift('deny.toml', shaped, own, {
      narrowable: ['licenses.allow'],
      extendable: ['bans.deny'],
    }).map((finding) => finding.message);

  test("a copy of the shape's file, or one that fills the product's own lists, passes", () => {
    expect(drift(shaped)).toEqual([]);
    expect(
      drift(
        shaped.replace(
          'skip = []',
          'skip = [{ crate = "syn@1", reason = "a proc macro" }]',
        ),
      ),
    ).toEqual([]);
  });

  test("an extendable list may gain entries but keeps the shape's, in any key order", () => {
    expect(
      drift(
        shaped.replace(
          'deny = [{ crate = "axum", wrappers = ["app"] }]',
          'deny = [{ wrappers = ["app"], crate = "axum" }, { crate = "openssl", reason = "rustls only" }]',
        ),
      ),
    ).toEqual([]);
    expect(
      drift(
        shaped.replace(
          'deny = [{ crate = "axum", wrappers = ["app"] }]',
          'deny = [{ crate = "axum", wrappers = ["app", "kit"] }]',
        ),
      ),
    ).toEqual([
      'bans.deny is [{"crate":"axum","wrappers":["app","kit"]}]; the shape sets [{"crate":"axum","wrappers":["app"]}] (a product may only add entries; the shape\'s stay)',
    ]);
  });

  test('a narrowable list may lose entries but gain none', () => {
    expect(drift(shaped.replace(', "Apache-2.0"', ''))).toEqual([]);
    expect(drift(shaped.replace('"MIT"', '"MIT", "GPL-3.0"'))).toEqual([
      'licenses.allow is ["MIT","GPL-3.0","Apache-2.0"]; the shape sets ["MIT","Apache-2.0"] (a product may only remove entries)',
    ]);
  });

  test('a changed, missing or added key is a finding', () => {
    expect(drift(shaped.replace('"deny"', '"warn"'))).toEqual([
      'bans.wildcards is "warn"; the shape sets "deny"',
    ]);
    expect(drift(shaped.replace('confidence-threshold = 0.93\n', ''))).toEqual([
      'licenses.confidence-threshold is missing; the shape sets 0.93',
    ]);
    expect(drift(`${shaped}\n[licenses.private]\nignore = true\n`)).toEqual([
      'licenses.private.ignore is not in the shape; a product fills only the lists marked as its own',
    ]);
  });

  test('a file that does not parse, or another format that differs, is a finding', () => {
    expect(drift('[licenses')[0]).toStartWith('does not parse');
    expect(configDrift('rules.txt', 'a\n', 'a\n')).toEqual([]);
    expect(configDrift('rules.txt', 'a\n', 'b\n')).toEqual([
      { file: 'rules.txt', message: "differs from the shape's copy" },
    ]);
  });
});

describe('checkToolchainConfig', () => {
  test("a shaped project's missing or loosened config is red", async () => {
    const root = await testTempDir('toolchain-config-');
    await exec(['git', 'init', '-q'], { cwd: root });
    await writeFile(
      join(root, 'harness.config.ts'),
      "export default { projects: [{ name: 'app', shape: 'rust-wasm', path: 'apps/app', stages: {}, artifacts: [{ path: 'target/app.wasm', maxBytes: 10 }, { path: 'assets/app.wasm', maxBytes: 10 }] }] };\n",
    );
    const project = join(root, 'apps', 'app');
    await mkdir(join(project, '.config'), { recursive: true });
    for (const config of [
      'rust-toolchain.toml',
      'rustfmt.toml',
      'clippy.toml',
      'deny.toml',
    ])
      await writeFile(
        join(project, config),
        (await shapeFile('rust-wasm', config, 'app')) ?? '',
      );
    await writeFile(
      join(project, 'clippy.toml'),
      `max-fn-params-bools = 9\n${(await shapeFile('rust-wasm', 'clippy.toml', 'app')) ?? ''}`,
    );
    await mkdir(join(project, 'crates', 'domain'), { recursive: true });
    await mkdir(join(project, 'crates', 'kit'), { recursive: true });
    await mkdir(join(project, 'crates', 'api'), { recursive: true });
    await mkdir(join(project, 'tools', 'gen'), { recursive: true });
    for (const crate of ['domain', 'kit'])
      await writeFile(
        join(project, 'crates', crate, 'Cargo.toml'),
        `[package]\nname = "${crate}"\n`,
      );
    await writeFile(
      join(project, 'crates', 'kit', 'clippy.toml'),
      (
        (await shapeFile('rust-wasm', 'crates/kit/clippy.toml', 'app')) ?? ''
      ).replace(
        '  { path = "std::rc::Rc"',
        '  { path = "std::sync::Mutex", reason = "the product\'s own" },\n  { path = "std::rc::Rc"',
      ),
    );
    await writeFile(
      join(project, 'crates', 'api', 'clippy.toml'),
      (await shapeFile('rust-wasm', 'crates/api/clippy.toml', 'app')) ?? '',
    );
    await writeFile(join(project, 'tools', 'gen', 'clippy.toml'), '');
    await writeFile(
      join(project, '.clippy.toml'),
      'too-many-arguments-threshold = 20\n',
    );
    await writeFile(
      join(project, 'crates', 'domain', 'rustfmt.toml'),
      'max_width = 200\n',
    );
    await writeFile(join(project, 'rust-toolchain'), 'nightly\n');
    const stray =
      "a config file beside the shape's (rust-toolchain.toml, rustfmt.toml, clippy.toml, deny.toml, .config/nextest.toml): the tool reads it instead of or on top of the shape's copy; remove it";
    const result = await checkToolchainConfig(root);
    expect(result.findings).toEqual([
      { file: 'apps/app/.clippy.toml', message: stray },
      { file: 'apps/app/crates/api/clippy.toml', message: stray },
      { file: 'apps/app/crates/domain/rustfmt.toml', message: stray },
      { file: 'apps/app/rust-toolchain', message: stray },
      { file: 'apps/app/tools/gen/clippy.toml', message: stray },
      {
        file: 'harness.config.ts',
        message:
          'the artifact assets/app.wasm of app is not under target/, where the cargo build writes; the artifact steps would check another file',
      },
      {
        file: 'apps/app/clippy.toml',
        message:
          'max-fn-params-bools is not in the shape; a product fills only the lists marked as its own',
      },
      {
        file: 'apps/app/.config/nextest.toml',
        message: 'missing: the shape rust-wasm writes it',
      },
      {
        file: 'apps/app/crates/domain/clippy.toml',
        message:
          'missing: the shape rust-wasm writes one for this crate; copy shapes/rust-wasm/project/crates/domain/clippy.toml',
      },
    ]);
  });

  test('flags interfaceSnapshot on a rust-native artifact', async () => {
    const root = await testTempDir('toolchain-config-native-');
    await exec(['git', 'init', '-q'], { cwd: root });
    await writeFile(
      join(root, 'harness.config.ts'),
      "export default { projects: [{ name: 'svc', shape: 'rust-native', path: '.', stages: {}, artifacts: [{ path: 'target/release/svc', maxBytes: 10, interfaceSnapshot: 'wit/svc.wit' }] }] };\n",
    );
    await mkdir(join(root, '.config'), { recursive: true });
    for (const config of [
      'rust-toolchain.toml',
      'rustfmt.toml',
      'clippy.toml',
      'deny.toml',
      '.config/nextest.toml',
    ])
      await writeFile(
        join(root, config),
        (await shapeFile('rust-native', config, 'svc')) ?? '',
      );
    const result = await checkToolchainConfig(root);
    expect(result.findings).toEqual([
      {
        file: 'harness.config.ts',
        message:
          'the artifact target/release/svc of svc sets interfaceSnapshot, which rust-native does not support (native binaries have no WIT interface); remove interfaceSnapshot',
      },
    ]);
  });
});
