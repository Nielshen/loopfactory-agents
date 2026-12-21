import { describe, expect, test } from 'bun:test';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import {
  allowedImport,
  bindingFindings,
  checkHostSeam,
  worldFindings,
} from './host-seam.ts';

const FIXTURES = join(import.meta.dir, 'fixtures', 'rust', 'host-seam');

/** A temp repo of the given files. */
async function repo(
  files: Record<string, string>,
): Promise<{ dir: string; files: string[] }> {
  const dir = await testTempDir('host-seam-repo-');
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }),
  );
  return { dir, files: Object.keys(files).toSorted() };
}

/** The green fixture app, with a violation's files over it. */
async function fixture(
  violation?: string,
): Promise<{ root: string; files: string[] }> {
  const root = await testTempDir('host-seam-');
  await cp(join(FIXTURES, 'green'), root, { recursive: true });
  if (violation !== undefined)
    await cp(join(FIXTURES, violation), root, { recursive: true });
  const files = [
    ...new Bun.Glob('**/*').scanSync({ cwd: root, dot: true }),
  ].toSorted();
  return { root, files };
}

describe('host-seam', () => {
  test('green: bindings only in the component host.rs, the world imports wasi: and listed host interfaces, tests and comments aside', async () => {
    const { root, files } = await fixture();
    const start = performance.now();
    const result = await checkHostSeam(root, files);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result.findings).toEqual([]);
  });

  test('a binding outside the host module is red, spread over lines, in a string or in a fixtures module under src/; so is a host.rs of a crate that is no app', async () => {
    const { root, files } = await fixture('binding');
    const result = await checkHostSeam(root, files);
    expect(
      result.findings.map((finding) => [
        finding.file,
        finding.line,
        finding.message.split(' outside')[0],
      ]),
    ).toEqual([
      ['crates/kit/src/host.rs', 2, 'names wit_bindgen'],
      ['crates/kit/src/lib.rs', 2, 'names a wasmcloud: interface'],
      ['crates/kit/src/lib.rs', 3, 'names wit_bindgen'],
      ['src/app.rs', 2, 'names wasmcloud::'],
      ['src/app.rs', 6, 'names generate!'],
      ['src/fixtures/bind.rs', 2, 'names wit_bindgen'],
    ]);
    expect(result.findings[0]?.message).toContain(
      'move the binding into src/host.rs',
    );
  });

  test('a world that imports another host interface, a function of its own or includes a foreign world is red', async () => {
    const { root, files } = await fixture('world');
    const result = await checkHostSeam(root, files);
    expect(
      result.findings.map((finding) => [
        finding.file,
        finding.line,
        finding.message.split(':')[0],
      ]),
    ).toEqual([
      ['wit/world.wit', 5, 'import wasmcloud'],
      ['wit/world.wit', 6, 'import clock'],
      ['wit/world.wit', 7, 'include example'],
    ]);
  });

  test('the rule reads only what it is given and fails whatever check.lint says', async () => {
    const { root } = await fixture('binding');
    const result = await checkHostSeam(root, [
      'Cargo.toml',
      'app.toml',
      'src/app.rs',
      'wit/world.wit',
    ]);
    expect(result.findings.map((finding) => finding.file)).toEqual([
      'src/app.rs',
      'src/app.rs',
    ]);
    expect(result.notices).toEqual([]);
  });

  test('the crates built into an app are checked wherever they lie; a platform component and a crate the app does not use are not', async () => {
    const root = await repo({
      'Cargo.toml':
        '[workspace]\nmembers = ["apps/*", "crates/*"]\nexclude = ["vendor/binder", "images/probe"]\n',
      'apps/notes/Cargo.toml':
        '[package]\nname = "notes"\n[dependencies]\nkit = { path = "../../crates/kit" }\n',
      'apps/notes/app.toml': 'schema = 1\n',
      'apps/notes/wit/world.wit':
        'world app { import wasi:config/store@0.2.0-rc.1; }\n',
      'apps/notes/src/host.rs': 'wit_bindgen::generate!({});\n',
      'crates/kit/Cargo.toml': '[package]\nname = "kit"\n',
      'crates/kit/src/lib.rs': 'pub use wasmcloud::nats;\n',
      'crates/other/Cargo.toml': '[package]\nname = "other"\n',
      'crates/other/src/lib.rs': 'wit_bindgen::generate!({});\n',
      'images/probe/Cargo.toml': '[package]\nname = "probe"\n',
      'images/probe/wit/world.wit':
        'world probe { import example:own/thing; }\n',
      'images/probe/src/lib.rs': 'wit_bindgen::generate!({});\n',
    });
    const result = await checkHostSeam(root.dir, root.files);
    expect(result.findings.map((finding) => finding.file)).toEqual([
      'crates/kit/src/lib.rs',
    ]);
  });

  test('a path dependency outside the workspace is red (A: a standalone app and ../../libs; B: an excluded crate with a workspace of its own)', async () => {
    const binder = 'wit_bindgen::generate!({ world: "x" });\n';
    const standalone = await repo({
      'apps/notes/Cargo.toml':
        '[package]\nname = "notes"\n[workspace]\n[dependencies]\nbinder = { path = "../../libs/binder" }\n',
      'apps/notes/app.toml': 'schema = 1\n',
      'apps/notes/src/lib.rs': '',
      'libs/binder/Cargo.toml': '[package]\nname = "binder"\n',
      'libs/binder/src/lib.rs': binder,
    });
    expect(
      (await checkHostSeam(standalone.dir, standalone.files)).findings.map(
        (finding) => finding.file,
      ),
    ).toEqual(['libs/binder/src/lib.rs']);
    const excluded = await repo({
      'Cargo.toml':
        '[workspace]\nmembers = ["apps/*"]\nexclude = ["vendor/binder"]\n',
      'apps/notes/Cargo.toml':
        '[package]\nname = "notes"\n[dependencies]\nbinder = { path = "../../vendor/binder" }\n',
      'apps/notes/app.toml': 'schema = 1\n',
      'vendor/binder/Cargo.toml': '[package]\nname = "binder"\n[workspace]\n',
      'vendor/binder/src/lib.rs': binder,
    });
    expect(
      (await checkHostSeam(excluded.dir, excluded.files)).findings.map(
        (finding) => finding.file,
      ),
    ).toEqual(['vendor/binder/src/lib.rs']);
  });

  test('skips rust-native projects while still checking rust-wasm projects in the same repo', async () => {
    const mixed = await repo({
      'apps/native/Cargo.toml': '[package]\nname = "native"\n',
      'apps/native/app.toml': 'schema = 1\n',
      'apps/native/src/lib.rs':
        'generate!({ world: "x" });\nuse wasmcloud::nats;\n',
      'apps/wasm/Cargo.toml': '[package]\nname = "wasm"\n',
      'apps/wasm/app.toml': 'schema = 1\n',
      'apps/wasm/src/lib.rs': 'wit_bindgen::generate!({});\n',
    });
    const projects = [
      { name: 'native', path: 'apps/native', shape: 'rust-native', stages: {} },
      { name: 'wasm', path: 'apps/wasm', shape: 'rust-wasm', stages: {} },
    ];
    const result = await checkHostSeam(mixed.dir, mixed.files, projects);
    expect(result.findings.map((finding) => finding.file)).toEqual([
      'apps/wasm/src/lib.rs',
    ]);
    const nativeOnly = await checkHostSeam(mixed.dir, mixed.files, [
      { name: 'root', path: '.', shape: 'rust-native', stages: {} },
    ]);
    expect(nativeOnly.findings).toEqual([]);
  });

  test('a root rust-native project does not shadow a nested rust-wasm project, even at a one-character path', async () => {
    const nested = await repo({
      'Cargo.toml': '[package]\nname = "root"\n',
      'app.toml': 'schema = 1\n',
      'src/lib.rs': 'generate!({});\n',
      'w/Cargo.toml': '[package]\nname = "w"\n',
      'w/app.toml': 'schema = 1\n',
      'w/src/lib.rs': 'wit_bindgen::generate!({});\n',
    });
    const result = await checkHostSeam(nested.dir, nested.files, [
      { name: 'root', path: '.', shape: 'rust-native', stages: {} },
      { name: 'w', path: 'w', shape: 'rust-wasm', stages: {} },
    ]);
    expect(result.findings.map((finding) => finding.file)).toEqual([
      'w/src/lib.rs',
    ]);
  });
});

describe('binding markers', () => {
  test('comments aside, literals and whitespace counted', () => {
    expect(
      bindingFindings('a.rs', '// wasmcloud::x\n/* wit_bindgen */\n'),
    ).toEqual([]);
    expect(
      bindingFindings('a.rs', 'let s = "//"; wit_bindgen::x();').map(
        (finding) => finding.line,
      ),
    ).toEqual([1]);
    expect(
      bindingFindings('a.rs', 'let c = \'"\'; let s = "wasmcloud:nats";'),
    ).toHaveLength(1);
    for (const line of ['generate ! ( x )', 'generate![x]', 'x::generate!{}'])
      expect(bindingFindings('a.rs', line)).toHaveLength(1);
    expect(
      bindingFindings('a.rs', 'fn generate() {} let g = generate();'),
    ).toEqual([]);
  });

  test('one finding per line, the most specific marker named', () => {
    const findings = bindingFindings(
      'a.rs',
      'use wasmcloud::nats; wit_bindgen::generate!({});\n',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toStartWith('names wasmcloud::');
  });
});

describe('world imports', () => {
  test('wasi: and the listed host interfaces pass, a local use passes', () => {
    expect(allowedImport('wasi:http/types@0.3.2')).toBe(true);
    expect(allowedImport('wasmcloud:postgres/query@0.1.0')).toBe(true);
    expect(allowedImport('wasmcloud:secrets/store')).toBe(false);
    expect(
      worldFindings(
        'wit/world.wit',
        'package a:b;\ninterface i { use types.{t}; }\nworld w { import i; }\n',
      ).map((finding) => finding.message.split(':')[0]),
    ).toEqual(['import i']);
  });
});
