import { describe, expect, test } from 'bun:test';
import { shapeFile } from '../check/toolchain-config.ts';
import {
  attributes,
  cargoConfigFiles,
  cargoLoosenings,
  lintFlags,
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
});

describe('lintFlags', () => {
  test('-A, --allow and --cap-lints in any spelling are findings; -W only when it weakens', () => {
    const messages = (flags: string[]): string[] =>
      lintFlags('$RUSTFLAGS', 'RUSTFLAGS', flags).map(
        (finding) => finding.message,
      );
    expect(
      messages([
        '-A',
        'clippy::unwrap_used',
        '-Aclippy::todo',
        '--allow=dead_code',
        '--cap-lints=warn',
        '-D',
        'warnings',
        '-W',
        'clippy::unwrap_used',
        '-Wclippy::eq_op',
      ]),
    ).toEqual([
      'RUSTFLAGS allows clippy::unwrap_used; loosen in the code with #[expect(…, reason = "…")]',
      'RUSTFLAGS allows clippy::todo; loosen in the code with #[expect(…, reason = "…")]',
      'RUSTFLAGS allows dead_code; loosen in the code with #[expect(…, reason = "…")]',
      'RUSTFLAGS caps every lint at warn (--cap-lints); loosen single lints with #[expect]',
      'RUSTFLAGS sets clippy::eq_op to warn, which weakens it: clippy.eq_op is denied by default',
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

  test('rustflags in a cargo config and lint flags in the environment are findings', () => {
    const result = scan(
      {
        '.cargo/config.toml':
          '[target.wasm32-wasip2]\nrustflags = ["-A", "clippy::unwrap_used"]\n[build]\nrustdocflags = "--cap-lints allow"\n',
      },
      SHAPED,
      {
        CARGO_ENCODED_RUSTFLAGS: '-Aclippy::todo\u001F-Dwarnings',
        RUSTDOCFLAGS: '-D warnings',
        CARGO_TARGET_WASM32_WASIP2_RUSTFLAGS: '--allow dead_code',
      },
    );
    expect(result.findings).toEqual([
      'target.wasm32-wasip2.rustflags allows clippy::unwrap_used; loosen in the code with #[expect(…, reason = "…")]',
      'build.rustdocflags caps every lint at allow (--cap-lints); loosen single lints with #[expect]',
      'CARGO_ENCODED_RUSTFLAGS allows clippy::todo; loosen in the code with #[expect(…, reason = "…")]',
      'CARGO_TARGET_WASM32_WASIP2_RUSTFLAGS allows dead_code; loosen in the code with #[expect(…, reason = "…")]',
    ]);
  });
});
