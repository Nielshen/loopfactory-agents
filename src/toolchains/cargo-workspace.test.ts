import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SHAPES_DIR } from '../harness-facts.ts';
import { workspaceFindings } from './cargo-workspace.ts';

const ALLOWED =
  'fn main() {\n    println!("cargo::rerun-if-changed=web/dist");\n}\n';

function findings(
  manifests: Record<string, string>,
  other: Record<string, string> = {},
  allowed: readonly string[] = [ALLOWED],
): [string, string][] {
  const parsed = new Map(
    Object.entries(manifests).map(([path, text]) => [
      path,
      Bun.TOML.parse(text) as Record<string, unknown>,
    ]),
  );
  return workspaceFindings(
    parsed,
    new Map([...Object.entries(manifests), ...Object.entries(other)]),
    allowed,
  ).map((finding) => [finding.file, finding.message.split(':')[0] ?? '']);
}

const ROOT = '[package]\nname = "app"\n\n[workspace]\n';
const NOT_COPY = "a build script that is not the shape's copy";

describe('workspaceFindings', () => {
  test("a build script must be the shape's copy, line endings aside; package.build may name no other file; build = false is none", () => {
    expect(findings({ 'Cargo.toml': ROOT }, { 'build.rs': ALLOWED })).toEqual(
      [],
    );
    expect(
      findings(
        { 'Cargo.toml': ROOT },
        { 'build.rs': ALLOWED.replaceAll('\n', '\r\n') },
      ),
    ).toEqual([]);
    expect(
      findings(
        { 'Cargo.toml': ROOT },
        { 'build.rs': `${ALLOWED}// one more line\n` },
      ),
    ).toEqual([['build.rs', NOT_COPY]]);
    expect(
      findings({ 'Cargo.toml': ROOT }, { 'build.rs': ALLOWED }, []),
    ).toEqual([['build.rs', NOT_COPY]]);
    expect(
      findings({
        'Cargo.toml': ROOT.replace(
          'name = "app"',
          'name = "app"\nbuild = "tools/gen.rs"',
        ),
      }),
    ).toEqual([['Cargo.toml', 'package.build names tools/gen.rs']]);
    expect(
      findings(
        {
          'Cargo.toml': ROOT.replace(
            'name = "app"',
            'name = "app"\nbuild = false',
          ),
        },
        { 'build.rs': 'fn main() {}\n' },
      ),
    ).toEqual([]);
    expect(
      findings({ 'Cargo.toml': ROOT }, { 'src/build.rs': 'fn main() {}\n' }),
    ).toEqual([]);
  });

  test("a build script that touches clippy's environment is a finding even as the shape's copy", () => {
    const script =
      'fn main() {\n    println!("cargo::rustc-env=CLIPPY_CONF_DIR=x");\n}\n';
    expect(
      findings({ 'Cargo.toml': ROOT }, { 'build.rs': script }, [script]),
    ).toEqual([
      [
        'build.rs',
        "a build script that sets clippy's environment (rustc-env=CLIPPY…, CLIPPY_ARGS)",
      ],
    ]);
    expect(
      findings(
        {
          'Cargo.toml': ROOT,
          'crates/x/Cargo.toml': '[package]\nname = "x"\n',
        },
        {
          'crates/x/build.rs': 'const A: &str = "CLIPPY_ARGS";\nfn main() {}\n',
        },
      ).map(([file]) => file),
    ).toEqual(['crates/x/build.rs', 'crates/x/Cargo.toml']);
  });

  test("the shape's build script is the kit's web/dist embedder and has no clippy tripwire", async () => {
    const copy = await readFile(
      join(SHAPES_DIR, 'rust-wasm', 'project', 'build.rs'),
      'utf8',
    );
    expect(copy).toContain('web/dist');
    expect(
      findings({ 'Cargo.toml': ROOT }, { 'build.rs': copy }, [copy]),
    ).toEqual([]);
  });

  test('exclude, a second [workspace] and a path dependency outside the project are findings; default-members is not', () => {
    expect(
      findings({
        'Cargo.toml': `${ROOT}members = ["crates/*"]\ndefault-members = ["."]\nexclude = ["vendor/x"]\n\n[workspace.dependencies]\nfar = { path = "../far" }\n\n[dependencies]\nshared = { path = "../shared" }\n`,
        'vendor/x/Cargo.toml': '[package]\nname = "x"\n\n[workspace]\n',
      }),
    ).toEqual([
      [
        'Cargo.toml',
        '[workspace] exclude leaves crates out of the steps, which run with --workspace; list every crate in members',
      ],
      ['Cargo.toml', 'a path dependency outside the project (../shared)'],
      ['Cargo.toml', 'a path dependency outside the project (../far)'],
      ['vendor/x/Cargo.toml', 'a second [workspace]'],
      ['vendor/x/Cargo.toml', 'not a member of the root workspace'],
    ]);
  });

  test('a package is a member through the members globs (a trailing slash too) or a path dependency of a member, of a target table or through workspace = true; any other, and an unused workspace dependency, is a finding', () => {
    const member = (name: string, extra = ''): string =>
      `[package]\nname = "${name}"\n${extra}`;
    expect(
      findings({
        'Cargo.toml': `${ROOT}members = ["crates/*", "tools/slash/"]\n\n[workspace.dependencies]\nshared = { path = "libs/shared" }\nunused = { path = "libs/unused" }\n\n[dependencies]\nnear = { path = "libs/near" }\n`,
        'crates/tool/Cargo.toml': member(
          'tool',
          '\n[target.\'cfg(unix)\'.dev-dependencies]\ndeep = { path = "../../libs/deep" }\nshared = { workspace = true }\n',
        ),
        'tools/slash/Cargo.toml': member('slash'),
        'libs/near/Cargo.toml': member('near'),
        'libs/deep/Cargo.toml': member('deep'),
        'libs/shared/Cargo.toml': member('shared'),
        'libs/unused/Cargo.toml': member('unused'),
        'libs/lost/Cargo.toml': member('lost'),
      }).map(([file]) => file),
    ).toEqual(['libs/unused/Cargo.toml', 'libs/lost/Cargo.toml']);
  });
});
