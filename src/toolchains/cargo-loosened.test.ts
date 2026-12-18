import { describe, expect, test } from 'bun:test';
import { shapeFile } from '../check/toolchain-config.ts';
import { attributeNotices, cargoLoosenings } from './cargo-loosened.ts';

const SHAPED = new Map([
  ['Cargo.toml', (await shapeFile('rust-wasm', 'Cargo.toml', 'app')) ?? ''],
]);

function scan(files: Record<string, string>): {
  notices: readonly string[];
  findings: readonly string[];
} {
  const result = cargoLoosenings.scan(new Map(Object.entries(files)), SHAPED);
  return {
    notices: result.notices,
    findings: result.findings.map((finding) => finding.message),
  };
}

describe('attributeNotices', () => {
  test('lists every allow and expect with its reason, inner ones and those in cfg_attr too', () => {
    const source = [
      '//! A crate.',
      '#![allow(clippy::module_name_repetitions, reason = "the API names, \\"as\\" given")]',
      '',
      '/// Docs: #[allow(dead_code)] in a comment is not one.',
      '// #[expect(clippy::todo)]',
      '#[expect(clippy::unwrap_used, clippy::expect_used, reason = "a test helper")]',
      'fn helper() {}',
      '#[cfg_attr(test, allow(dead_code))]',
      'fn other() {}',
      '#[derive(Debug)]',
      'struct Plain;',
    ].join('\n');
    expect(attributeNotices('src/lib.rs', source)).toEqual([
      'src/lib.rs:2: #![allow(clippy::module_name_repetitions)]: the API names, \\"as\\" given',
      'src/lib.rs:6: #[expect(clippy::unwrap_used, clippy::expect_used)]: a test helper',
      'src/lib.rs:8: #[allow(dead_code)]: no reason',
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

  test("a lint lowered, dropped or allowed in Cargo.toml's [workspace.lints] is a finding", () => {
    const manifest = (SHAPED.get('Cargo.toml') ?? '')
      .replace('unwrap_used = "warn"', 'unwrap_used = "allow"')
      .replace('unsafe_code = "deny"\n', '')
      .replace(
        '[workspace.lints.clippy]\n',
        '[workspace.lints.clippy]\nall = "warn"\ndead_code = "allow"\nnursery = "warn"\n',
      );
    expect(scan({ 'Cargo.toml': manifest }).findings).toEqual([
      '[workspace.lints] lacks rust.unsafe_code = "deny" of the shape',
      '[workspace.lints] lowers clippy.unwrap_used to "allow"; the shape sets "warn"',
      `[workspace.lints] sets clippy.all to "warn", which lowers Clippy's deny-by-default lints`,
      '[workspace.lints] allows clippy.dead_code; loosen in the code with #[expect(…, reason = "…")]',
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
});
