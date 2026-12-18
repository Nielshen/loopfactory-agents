import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkLoosened } from '../check/loosened.ts';
import { exec } from '../check/shared.ts';
import { shapeFile } from '../check/toolchain-config.ts';
import { testTempDir } from '../machine/test-temp.ts';
import {
  attributes,
  cargoConfigFiles,
  cargoLoosenings,
  forbiddenClippy,
} from './cargo-loosened.ts';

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
  test('lists every allow, expect and warn with its reason, inner ones, raw names and those in cfg_attr too, outside comments and strings', () => {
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
      '#[r#allow(clippy::too_many_lines, reason = "a table")]',
      'struct Plain;',
    ].join('\n');
    expect(attributes('src/lib.rs', source)).toEqual([
      'src/lib.rs:2: #![allow(clippy::module_name_repetitions)]: the API names, \\"as\\" given',
      'src/lib.rs:9: #[expect(clippy::unwrap_used, clippy::expect_used)]: a test helper',
      'src/lib.rs:11: #[allow(dead_code)]: no reason',
      'src/lib.rs:13: #[warn(missing_docs)]: no reason',
      'src/lib.rs:14: #[allow(clippy::too_many_lines)]: a table',
    ]);
  });

  test('a notice says what an attribute weakens: a lint denied by default or by the shape, or a group, read as rustc reads the path', () => {
    const shapeLints = new Map([
      ['clippy.allow_attributes', { level: 'deny', priority: 0 }],
    ]);
    const listed = (line: string): string =>
      attributes('src/lib.rs', line, shapeLints).join('');
    expect(listed('#![allow(clippy::eq_op, reason = "x")]')).toBe(
      'src/lib.rs:1: #![allow(clippy::eq_op)]: x (clippy.eq_op is denied by default)',
    );
    expect(listed('#![warn(clippy::allow_attributes)]')).toContain(
      '(the shape denies clippy.allow_attributes)',
    );
    expect(listed('#![expect(clippy :: pedantic, reason = "x")]')).toContain(
      '(clippy.pedantic is a whole group)',
    );
    expect(listed('#![allow(clippy::r#eq_op, reason = "x")]')).toContain(
      '(clippy.eq_op is denied by default)',
    );
    expect(listed('#[warn(clippy::unwrap_used)]')).not.toContain(' (');
  });

  test('an attribute a macro builds is listed as unread: $level(…), $meta, cfg_attr(x, $meta)', () => {
    const source = [
      'macro_rules! quiet {',
      '    ($level:ident, $item:item) => { #[$level(clippy::eq_op, reason = "x")] $item };',
      '}',
      'macro_rules! relax {',
      '    ($m:meta, $i:item) => { #[$m] $i };',
      '}',
      'macro_rules! maybe {',
      '    ($m:meta, $i:item) => { #[cfg_attr(test, $m)] $i };',
      '}',
      'macro_rules! documented {',
      '    ($d:expr, $i:item) => { #[doc = $d] $i };',
      '}',
    ].join('\n');
    expect(attributes('src/lib.rs', source)).toEqual([
      'src/lib.rs:2: #[$level(clippy::eq_op, reason = "x")]: built by a macro, its lint level is not read here',
      'src/lib.rs:5: #[$m]: built by a macro, its lint level is not read here',
      'src/lib.rs:8: #[cfg_attr(test, $m)]: built by a macro, its lint level is not read here',
    ]);
  });
});

describe('forbiddenClippy', () => {
  test('lowering a Clippy lint clippy forbids, or a group that holds one, is a finding, wasm32-only code too; other lints and macro-built attributes are not', () => {
    const source = [
      '#![cfg_attr(target_arch = "wasm32", allow(clippy::eq_op, reason = "x"))]',
      '#[cfg(target_arch = "wasm32")]',
      '#[expect(clippy :: r#correctness, reason = "x")]',
      'mod web {}',
      '#[warn(clippy::allow_attributes)]',
      'fn a() {}',
      '#[allow(clippy::all, clippy::restriction)]',
      'fn b() {}',
      '#[expect(clippy::unwrap_used, clippy::pedantic, unsafe_code, reason = "x")]',
      '#[allow(clippy::useless_attribute)]',
      'fn c() {}',
      'macro_rules! quiet { ($level:ident) => { #[$level(clippy::all)] fn d() {} }; }',
      '// #[allow(clippy::eq_op)]',
    ].join('\n');
    expect(
      forbiddenClippy('src/lib.rs', source).map(
        ({ line, message }) => `${line}: ${message}`,
      ),
    ).toEqual([
      '1: allow(clippy::eq_op): the shape does not let the source lower it; fix the code instead',
      '3: expect(clippy::correctness): the shape does not let the source lower it (a group that holds a forbidden lint); fix the code instead',
      '5: warn(clippy::allow_attributes): the shape does not let the source lower it; fix the code instead',
      '7: allow(clippy::all): the shape does not let the source lower it (a group that holds a forbidden lint); fix the code instead',
      '7: allow(clippy::restriction): the shape does not let the source lower it (a group that holds a forbidden lint); fix the code instead',
      '10: allow(clippy::useless_attribute): the shape does not let the source lower it; fix the code instead',
    ]);
    expect(
      scan({
        'src/lib.rs':
          '#[cfg_attr(target_arch = "wasm32", expect(clippy::eq_op, reason = "x"))]\nfn e() {}',
      }).findings,
    ).toEqual([
      'expect(clippy::eq_op): the shape does not let the source lower it; fix the code instead',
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

  test('a rustc wrapper that is the bare name sccache passes; a path, another wrapper, or sccache through another variable, does not', () => {
    const names = (env: Record<string, string>): string[] =>
      scan({}, SHAPED, env).findings.map(
        (finding) => finding.split(' ')[0] ?? '',
      );
    expect(
      names({ RUSTC_WRAPPER: 'sccache', RUSTC_WORKSPACE_WRAPPER: 'sccache' }),
    ).toEqual([]);
    expect(
      names({
        RUSTC_WRAPPER: '/usr/local/bin/sccache',
        RUSTC_WORKSPACE_WRAPPER: './sccache.sh',
        CARGO_BUILD_RUSTC_WRAPPER: 'sccache',
      }),
    ).toEqual([
      'CARGO_BUILD_RUSTC_WRAPPER',
      'RUSTC_WORKSPACE_WRAPPER',
      'RUSTC_WRAPPER',
    ]);
    expect(names({ RUSTC_WRAPPER: './tools/sccache' })).toEqual([
      'RUSTC_WRAPPER',
    ]);
  });

  test('build.rustc-wrapper = "sccache" in a config outside the repo passes as the variable does; in the repo, or another wrapper, it does not', () => {
    const user = '/srv/cargo-home/config.toml';
    const wrapper = (value: string): string =>
      `[build]\nrustc-wrapper = "${value}"\nrustc-workspace-wrapper = "${value}"\n`;
    expect(scan({ [user]: wrapper('sccache') }).findings).toEqual([]);
    expect(scan({ [user]: wrapper('/opt/bin/sccache') }).findings).toHaveLength(
      1,
    );
    expect(
      scan({ [user]: wrapper('./tools/sccache') }).findings[0],
    ).toStartWith('sets build.rustc-wrapper, build.rustc-workspace-wrapper:');
    expect(scan({ [user]: wrapper('cachepot') }).findings).toHaveLength(1);
    expect(
      scan({ '.cargo/config.toml': wrapper('sccache') }).findings,
    ).toHaveLength(1);
  });

  test("a cargo config above a project but inside the repo, or ignored by git, is the repo's own, closed", async () => {
    const root = await testTempDir('cargo-loosened-');
    await exec(['git', 'init', '-q'], { cwd: root });
    await mkdir(join(root, 'apps', 'app', 'src'), { recursive: true });
    await mkdir(join(root, '.cargo'), { recursive: true });
    await writeFile(
      join(root, 'apps', 'app', 'Cargo.toml'),
      '[package]\nname = "app"\n\n[lints]\nworkspace = true\n',
    );
    await writeFile(join(root, '.cargo', 'config.toml'), '[net]\nretry = 3\n');
    await mkdir(join(root, 'apps', 'app', '.cargo'), { recursive: true });
    await writeFile(join(root, '.gitignore'), '.cargo/\n');
    await writeFile(
      join(root, 'apps', 'app', '.cargo', 'config.toml'),
      '[build]\nrustflags = ["--cap-lints=allow"]\n',
    );
    const result = await checkLoosened(
      root,
      [{ name: 'app', path: 'apps/app', stages: {} }],
      { HOME: `${root}-home/` },
    );
    expect(result.findings.map((finding) => finding.file)).toEqual([
      'apps/app/.cargo/config.toml',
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
      CARGO_BUILD_TARGET: 'wasm32-wasip2',
      CARGO_BUILD_TARGET_DIR: '/tmp/t',
      CARGO_TARGET_DIR: '/tmp/t',
      CARGO_PROFILE_DEV_OVERFLOW_CHECKS: 'false',
      CARGO_UNSTABLE_BUILD_STD: 'true',
      CARGO_BUILD_JOBS: '4',
    });
    expect(result.findings.map((finding) => finding.split(' ')[0])).toEqual([
      'CARGO_ALIAS_CLIPPY',
      'CARGO_BUILD_RUSTC_WRAPPER',
      'CARGO_BUILD_TARGET',
      'CARGO_ENCODED_RUSTFLAGS',
      'CARGO_PROFILE_DEV_OVERFLOW_CHECKS',
      'CARGO_TARGET_WASM32_WASIP2_RUNNER',
      'CARGO_TARGET_WASM32_WASIP2_RUSTFLAGS',
      'CARGO_UNSTABLE_BUILD_STD',
      'CLIPPY_ARGS',
      'CLIPPY_CONF_DIR',
      'RUSTC_WRAPPER',
      'RUSTDOCFLAGS',
      'RUSTUP_TOOLCHAIN',
    ]);
    expect(result.findings[0]).toBe(
      "CARGO_ALIAS_CLIPPY is set: it changes how cargo builds or what Clippy checks behind the shape's config; unset it",
    );
  });
});
