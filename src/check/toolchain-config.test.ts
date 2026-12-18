import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHAPES_DIR } from '../harness-facts.ts';
import { exec } from './shared.ts';
import {
  checkToolchainConfig,
  configDrift,
  productLists,
  shapeFile,
} from './toolchain-config.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const DENY = join(SHAPES_DIR, 'rust-wasm', 'project', 'deny.toml');

describe('productLists', () => {
  test("the shape's deny.toml marks the lists the product fills", async () => {
    expect(productLists(await readFile(DENY, 'utf8'))).toEqual([
      'advisories.db-urls',
      'bans.deny',
      'bans.skip',
      'bans.build.allow-build-scripts',
    ]);
  });
});

describe('configDrift', () => {
  const shaped = [
    '[licenses]',
    'allow = ["MIT", "Apache-2.0"]',
    'confidence-threshold = 0.93',
    '',
    '[bans]',
    '# product: crates it never takes',
    'deny = []',
    'wildcards = "deny"',
    '',
  ].join('\n');
  const drift = (own: string): string[] =>
    configDrift('deny.toml', shaped, own, ['licenses.allow']).map(
      (finding) => finding.message,
    );

  test("a copy of the shape's file, or one that fills the product's own lists, passes", () => {
    expect(drift(shaped)).toEqual([]);
    expect(
      drift(
        shaped.replace(
          'deny = []',
          'deny = [{ crate = "openssl", reason = "rustls only" }]',
        ),
      ),
    ).toEqual([]);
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
    expect(configDrift('rules.txt', 'a\n', 'a\n', [])).toEqual([]);
    expect(configDrift('rules.txt', 'a\n', 'b\n', [])).toEqual([
      { file: 'rules.txt', message: "differs from the shape's copy" },
    ]);
  });
});

describe('checkToolchainConfig', () => {
  test("a shaped project's missing or loosened config is red", async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-toolchain-config-'));
    made.push(root);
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
      `${(await shapeFile('rust-wasm', 'clippy.toml', 'app')) ?? ''}too-many-lines-threshold = 400\n`,
    );
    await mkdir(join(project, 'crates', 'domain'), { recursive: true });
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
      { file: 'apps/app/crates/domain/rustfmt.toml', message: stray },
      { file: 'apps/app/rust-toolchain', message: stray },
      {
        file: 'harness.config.ts',
        message:
          'the artifact assets/app.wasm of app is not under target/, where the cargo build writes; the budget, validate and interface steps would check another file',
      },
      {
        file: 'apps/app/clippy.toml',
        message:
          'too-many-lines-threshold is not in the shape; a product fills only the lists marked as its own',
      },
      {
        file: 'apps/app/.config/nextest.toml',
        message: 'missing: the shape rust-wasm writes it',
      },
    ]);
  });
});
