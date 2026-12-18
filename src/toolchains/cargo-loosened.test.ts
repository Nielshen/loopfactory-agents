import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLoosened } from '../check/loosened.ts';
import { exec } from '../check/shared.ts';
import { shapeFile } from '../check/toolchain-config.ts';
import {
  attributes,
  cargoConfigFiles,
  cargoLoosenings,
} from './cargo-loosened.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const SHAPED = new Map([
  ['Cargo.toml', (await shapeFile('rust-wasm', 'Cargo.toml', 'app')) ?? ''],
]);

function scan(
  files: Record<string, string>,
  shape: ReadonlyMap<string, string> = SHAPED,
  env: Record<string, string> = {},
): {
  notices: readonly string[];
  findings: readonly string[];
} {
  const result = cargoLoosenings.scan(
    new Map(Object.entries(files)),
    shape,
    env,
  );
  return {
    notices: result.notices,
    findings: result.findings.map((finding) => finding.message),
  };
}

describe('attributes', () => {
  test('lists every allow, expect and warn with its reason, inner ones and those in cfg_attr too, outside comments and strings', () => {
    const source = [
      '//! A crate.',
      '#![allow(clippy::module_name_repetitions, reason = "the API names, \\"as\\" given")]',
      '',
      '/// Docs: #[allow(dead_code)] in a comment is not one.',
      '// #[expect(clippy::todo)]',
      '/* #[allow(clippy::todo)] /* nested */ #[allow(clippy::todo)] */',
      'const TEXT: &str = "#[allow(clippy::todo)]";',
      "const QUOTE: char = '\"';",
      '#[expect(clippy::unwrap_used, clippy::expect_used, reason = "a test helper")]',
      'fn helper() {}',
      '# [cfg_attr(test, allow(dead_code))]',
      'fn other() {}',
      '#[warn(missing_docs)]',
      '#[derive(Debug)]',
      'struct Plain;',
    ].join('\n');
    expect(attributes('src/lib.rs', source)).toEqual({
      notices: [
        'src/lib.rs:2: #![allow(clippy::module_name_repetitions)]: the API names, \\"as\\" given',
        'src/lib.rs:9: #[expect(clippy::unwrap_used, clippy::expect_used)]: a test helper',
        'src/lib.rs:11: #[allow(dead_code)]: no reason',
        'src/lib.rs:13: #[warn(missing_docs)]: no reason',
      ],
      findings: [],
    });
  });

  test('an allow or warn of a lint denied by default or by the shape, or of a group, is a finding; expect is not', () => {
    const shapeLints = new Map([
      ['clippy.allow_attributes', { level: 'deny', priority: 0 }],
    ]);
    const found = (line: string): string[] =>
      attributes('src/lib.rs', line, shapeLints).findings.map(
        (finding) => finding.message,
      );
    expect(found('#![allow(clippy::eq_op, reason = "x")]')).toEqual([
      '#[allow(clippy::eq_op)] weakens a lint: clippy.eq_op is denied by default; use #[expect(clippy::eq_op, reason = "…")] on the smallest item',
    ]);
    expect(found('#![warn(clippy::allow_attributes)]')[0]).toContain(
      'the shape denies clippy.allow_attributes',
    );
    expect(found('#![warn(clippy::pedantic)]')[0]).toContain(
      'clippy.pedantic is a whole group',
    );
    expect(found('#![warn(arithmetic_overflow)]')[0]).toContain(
      'rust.arithmetic_overflow is denied by default',
    );
    expect(found('#[expect(clippy::eq_op, reason = "x")]')).toEqual([]);
    expect(found('#[warn(clippy::unwrap_used)]')).toEqual([]);
  });

  test('a lint path is read as rustc reads it: spaces around :: and raw identifiers', () => {
    const found = (line: string): number =>
      attributes('src/lib.rs', line).findings.length;
    expect(found('#![allow(clippy :: all, reason = "x")]')).toBe(1);
    expect(found('#![allow(clippy::r#eq_op, reason = "x")]')).toBe(1);
    expect(found('#![allow(r#arithmetic_overflow, reason = "x")]')).toBe(1);
  });

  test('an expect over a group, or an inner expect over a denied lint, is a finding; an outer expect over one lint is not', () => {
    const found = (line: string): string[] =>
      attributes('src/lib.rs', line).findings.map((finding) => finding.message);
    expect(found('#![expect(clippy::correctness, reason = "x")]')).toEqual([
      "#![expect(clippy::correctness)] silences more than one item's finding: clippy.correctness holds lints denied by default; put #[expect] on the smallest item, over single lints",
    ]);
    expect(found('#[expect(clippy::pedantic, reason = "x")]')).toHaveLength(1);
    expect(found('#![expect(clippy::eq_op, reason = "x")]')).toHaveLength(1);
    expect(found('#![expect(clippy::unwrap_used, reason = "x")]')).toEqual([]);
    expect(found('#[expect(clippy::eq_op, reason = "x")]')).toEqual([]);
  });

  test('a lint attribute a macro builds is a finding: its level cannot be read', () => {
    const source = [
      'macro_rules! quiet {',
      '    ($level:ident, $item:item) => {',
      '        #[$level(clippy::eq_op, reason = "x")]',
      '        $item',
      '    };',
      '}',
      'macro_rules! keep {',
      '    ($(#[$meta:meta])* $item:item) => { $(#[$meta])* $item };',
      '}',
    ].join('\n');
    expect(attributes('src/lib.rs', source).findings).toEqual([
      {
        file: 'src/lib.rs',
        line: 3,
        message:
          '#[$level(clippy::eq_op, reason = "x")] is built by a macro, so its lint level cannot be read; write the attribute out',
      },
    ]);
  });
});

describe('cargoConfigFiles', () => {
  test('the config files cargo reads for a build in a directory', () => {
    expect(cargoConfigFiles('/r/app', { CARGO_HOME: '/h' }, true)).toEqual([
      '/r/app/.cargo/config.toml',
      '/r/app/.cargo/config',
      '/r/.cargo/config.toml',
      '/r/.cargo/config',
      '/.cargo/config.toml',
      '/.cargo/config',
      '/h/config.toml',
      '/h/config',
    ]);
    expect(cargoConfigFiles('/r', { HOME: '/u' }, false)).toEqual([
      '/.cargo/config.toml',
      '/.cargo/config',
      '/u/.cargo/config.toml',
      '/u/.cargo/config',
    ]);
  });
});

describe('cargoLoosenings', () => {
  test('the shape as rendered loosens nothing', () => {
    expect(scan({ 'Cargo.toml': SHAPED.get('Cargo.toml') ?? '' })).toEqual({
      notices: [],
      findings: [],
    });
  });

  test("a lint lowered, dropped, moved or allowed in Cargo.toml's [workspace.lints] is a finding", () => {
    const manifest = (SHAPED.get('Cargo.toml') ?? '')
      .replace('unwrap_used = "warn"', 'unwrap_used = "allow"')
      .replace('unsafe_code = "deny"\n', '')
      .replace('must_use_candidate = "allow"\n', '')
      .replace(
        'pedantic = { level = "warn", priority = -1 }',
        'pedantic = { level = "warn", priority = -2 }',
      )
      .replace(
        '[workspace.lints.clippy]\n',
        '[workspace.lints.clippy]\nall = "warn"\ndead_code = "allow"\nnursery = { level = "warn", priority = -1 }\nrestriction = { level = "warn", priority = 1 }\neq_op = "warn"\nself_assignment = "deny"\n',
      );
    expect(scan({ 'Cargo.toml': manifest }).findings).toEqual([
      '[workspace.lints] lacks rust.unsafe_code = "deny" of the shape',
      '[workspace.lints] moves clippy.pedantic to priority -2; the shape sets -1',
      '[workspace.lints] lowers clippy.unwrap_used to "allow"; the shape sets "warn"',
      '[workspace.lints] sets clippy.all to "warn", which lowers lints denied by default',
      '[workspace.lints] allows clippy.dead_code; loosen in the code with #[expect(…, reason = "…")]',
      '[workspace.lints] sets the group clippy.restriction to "warn" at priority 1, which can override the shape\'s single lints; give it a negative priority',
      '[workspace.lints] sets clippy.eq_op to "warn", which lowers lints denied by default',
    ]);
  });

  test('without a shape, allowed and deny-by-default lints still count', () => {
    const manifest = [
      '[workspace.lints.clippy]',
      'correctness = "allow"',
      'eq_op = "warn"',
      'unwrap_used = "warn"',
    ].join('\n');
    expect(scan({ 'Cargo.toml': manifest }, new Map()).findings).toEqual([
      '[workspace.lints] allows clippy.correctness; loosen in the code with #[expect(…, reason = "…")]',
      '[workspace.lints] sets clippy.eq_op to "warn", which lowers lints denied by default',
    ]);
  });

  test('a package without the workspace lints is a finding; machete ignores are listed', () => {
    const result = scan({
      'Cargo.toml': SHAPED.get('Cargo.toml') ?? '',
      'crates/domain/Cargo.toml': [
        '[package]',
        'name = "domain"',
        '',
        '[package.metadata.cargo-machete]',
        'ignored = ["serde"]',
      ].join('\n'),
    });
    expect(result.findings).toEqual([
      'the package does not take the workspace lints: write `[lints]` with `workspace = true`',
    ]);
    expect(result.notices).toEqual([
      'crates/domain/Cargo.toml: cargo-machete ignores serde (unused dependency gate)',
    ]);
  });

  test('a cargo config may set only source.* and what the shape sets, at any table; findings name keys, not values', () => {
    const config = [
      '[source.crates-io]',
      'replace-with = "mirror"',
      '[source.mirror]',
      'registry = "sparse+https://crates.example/index/"',
      '[build]',
      'rustflags = ["@lints.txt"]',
      'rustc-wrapper = "./w.sh"',
      '[env]',
      'CLIPPY_ARGS = { value = "-Aclippy::all", force = true }',
      '[alias]',
      'clippy = "check"',
      '[target.wasm32-wasip2]',
      'runner = "true"',
      '[registry]',
      'token = "secret-value"',
    ].join('\n');
    const findings = scan({ '.cargo/config.toml': config }).findings;
    expect(findings).toEqual([
      "sets build.rustflags, build.rustc-wrapper, env.CLIPPY_ARGS.value, env.CLIPPY_ARGS.force, alias.clippy, target.wasm32-wasip2.runner, registry.token: a cargo config may only say where crates come from (source.*) and what the shape's .cargo/config.toml sets, as flags, [env], [alias], another rustc, a wrapper or a runner can change what the steps check",
    ]);
    expect(findings.join('')).not.toContain('secret-value');
    const shaped = new Map([
      ...SHAPED,
      ['.cargo/config.toml', '[net]\noffline = false\n'],
    ]);
    expect(
      scan({ '.cargo/config.toml': '[net]\noffline = false\n' }, shaped)
        .findings,
    ).toEqual([]);
  });

  test('a cargo config outside the repo may set the key families that cannot change a lint; anything else in it stays a finding', () => {
    const families = [
      '[net]',
      'retry = 3',
      '[http]',
      'timeout = 30',
      '[registries.internal]',
      'index = "sparse+https://registry.example/index/"',
      '[registry]',
      'default = "internal"',
      '[term]',
      'color = "always"',
      '[cargo-new]',
      'vcs = "git"',
      '[install]',
      'root = "/opt/cargo"',
      '[build]',
      'jobs = 4',
      'target-dir = "/tmp/target"',
      '[profile.dev]',
      'debug = 0',
      'incremental = false',
      '[source.crates-io]',
      'replace-with = "internal"',
    ].join('\n');
    const user = '/srv/cargo-home/config.toml';
    expect(scan({ [user]: families }).findings).toEqual([]);
    expect(
      scan({ [user]: 'credential-provider = "cargo:token"\n' }).findings,
    ).toEqual([]);
    const findings = scan({
      [user]: `${families}\n[target.x86_64-unknown-linux-gnu]\nrustflags = ["-Aclippy::all"]\n[profile.release]\nopt-level = 0\n[alias]\nclippy = "check"\n`,
    }).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith(
      'sets profile.release.opt-level, target.x86_64-unknown-linux-gnu.rustflags, alias.clippy: a cargo config outside the repo',
    );
  });

  test("the repo's own cargo config stays closed: the families allowed outside it are findings there", () => {
    expect(
      scan({ '.cargo/config.toml': '[net]\nretry = 3\n[build]\njobs = 4\n' })
        .findings,
    ).toEqual([
      "sets net.retry, build.jobs: a cargo config may only say where crates come from (source.*) and what the shape's .cargo/config.toml sets, as flags, [env], [alias], another rustc, a wrapper or a runner can change what the steps check",
    ]);
  });

  test('a rustc wrapper named exactly sccache passes; another wrapper, or sccache through another variable, does not', () => {
    const names = (env: Record<string, string>): string[] =>
      scan({}, SHAPED, env).findings.map(
        (finding) => finding.split(' ')[0] ?? '',
      );
    expect(
      names({
        RUSTC_WRAPPER: '/usr/local/bin/sccache',
        RUSTC_WORKSPACE_WRAPPER: 'sccache',
      }),
    ).toEqual([]);
    expect(
      names({
        RUSTC_WRAPPER: '/usr/local/bin/sccache-cap-lints',
        RUSTC_WORKSPACE_WRAPPER: './sccache.sh',
        CARGO_BUILD_RUSTC_WRAPPER: 'sccache',
      }),
    ).toEqual([
      'CARGO_BUILD_RUSTC_WRAPPER',
      'RUSTC_WORKSPACE_WRAPPER',
      'RUSTC_WRAPPER',
    ]);
  });

  test("a cargo config above a project but inside the repo is the repo's own, closed", async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-cargo-loosened-'));
    made.push(root);
    await exec(['git', 'init', '-q'], { cwd: root });
    await mkdir(join(root, 'apps', 'app', 'src'), { recursive: true });
    await mkdir(join(root, '.cargo'), { recursive: true });
    await writeFile(
      join(root, 'apps', 'app', 'Cargo.toml'),
      '[package]\nname = "app"\n\n[lints]\nworkspace = true\n',
    );
    await writeFile(join(root, '.cargo', 'config.toml'), '[net]\nretry = 3\n');
    const result = await checkLoosened(
      root,
      [{ name: 'app', path: 'apps/app', stages: {} }],
      {},
    );
    expect(result.findings.map((finding) => finding.file)).toEqual([
      '.cargo/config.toml',
    ]);
  });

  test('a cargo config outside the repo that does not parse is reported without its text', () => {
    expect(
      scan({ '/srv/cargo-home/config.toml': 'token = cio_ABC\n' }).findings,
    ).toEqual(['is not valid TOML']);
  });

  test('a variable that changes how cargo builds or what Clippy checks is a finding when set, by name only', () => {
    const result = scan({}, SHAPED, {
      CARGO_ENCODED_RUSTFLAGS: '-Aclippy::todo',
      RUSTDOCFLAGS: '-D warnings',
      RUSTFLAGS: '',
      RUSTC_WRAPPER: './w.sh',
      CARGO_BUILD_RUSTC_WRAPPER: 'w',
      CARGO_ALIAS_CLIPPY: 'check',
      CLIPPY_CONF_DIR: '/elsewhere',
      CLIPPY_ARGS: '-Aclippy::all',
      CARGO_TARGET_WASM32_WASIP2_RUNNER: 'true',
      CARGO_TARGET_WASM32_WASIP2_RUSTFLAGS: '--allow dead_code',
      CARGO_HOME: '/h',
      RUSTUP_TOOLCHAIN: '1.100.1',
    });
    expect(result.findings.map((finding) => finding.split(' ')[0])).toEqual([
      'CARGO_ALIAS_CLIPPY',
      'CARGO_BUILD_RUSTC_WRAPPER',
      'CARGO_ENCODED_RUSTFLAGS',
      'CARGO_TARGET_WASM32_WASIP2_RUNNER',
      'CARGO_TARGET_WASM32_WASIP2_RUSTFLAGS',
      'CLIPPY_ARGS',
      'CLIPPY_CONF_DIR',
      'RUSTC_WRAPPER',
      'RUSTDOCFLAGS',
    ]);
    expect(result.findings[0]).toBe(
      "CARGO_ALIAS_CLIPPY is set: it changes how cargo builds or what Clippy checks behind the shape's config; unset it",
    );
  });
});
