import { describe, expect, test } from 'bun:test';
import { workspaceFindings } from './cargo-workspace.ts';

function findings(
  manifests: Record<string, string>,
  other: readonly string[] = [],
  shape: readonly string[] = [],
): [string, string][] {
  const parsed = new Map(
    Object.entries(manifests).map(([path, text]) => [
      path,
      Bun.TOML.parse(text) as Record<string, unknown>,
    ]),
  );
  return workspaceFindings(
    parsed,
    new Set([...Object.keys(manifests), ...other]),
    new Set(shape),
  ).map((finding) => [finding.file, finding.message.split(':')[0] ?? '']);
}

const ROOT = '[package]\nname = "app"\n\n[workspace]\n';

describe('workspaceFindings', () => {
  test('a build script the shape does not have is a finding, found or named; build = false is none', () => {
    expect(findings({ 'Cargo.toml': ROOT }, ['build.rs'])).toEqual([
      ['build.rs', 'a build script the shape does not have'],
    ]);
    expect(
      findings({
        'Cargo.toml': ROOT.replace(
          'name = "app"',
          'name = "app"\nbuild = "tools/gen.rs"',
        ),
      }),
    ).toEqual([['tools/gen.rs', 'a build script the shape does not have']]);
    expect(
      findings(
        {
          'Cargo.toml': ROOT.replace(
            'name = "app"',
            'name = "app"\nbuild = false',
          ),
        },
        ['build.rs'],
      ),
    ).toEqual([]);
    expect(
      findings({ 'Cargo.toml': ROOT }, ['build.rs'], ['build.rs']),
    ).toEqual([]);
    expect(findings({ 'Cargo.toml': ROOT }, ['src/build.rs'])).toEqual([]);
  });

  test('default-members, exclude and a second [workspace] are findings', () => {
    expect(
      findings({
        'Cargo.toml': `${ROOT}members = ["crates/*"]\ndefault-members = ["."]\nexclude = ["vendor/x"]\n`,
        'vendor/x/Cargo.toml': '[package]\nname = "x"\n\n[workspace]\n',
      }),
    ).toEqual([
      [
        'Cargo.toml',
        '[workspace] default-members leaves crates out of the steps, which run with --workspace; list every crate in members',
      ],
      [
        'Cargo.toml',
        '[workspace] exclude leaves crates out of the steps, which run with --workspace; list every crate in members',
      ],
      ['vendor/x/Cargo.toml', 'a second [workspace]'],
      ['vendor/x/Cargo.toml', 'not a member of the root workspace'],
    ]);
  });

  test('a package is a member through the members globs or a path dependency of a member, also of a target table or the workspace dependencies; any other is a finding', () => {
    const member = (name: string, extra = ''): string =>
      `[package]\nname = "${name}"\n${extra}`;
    expect(
      findings({
        'Cargo.toml': `${ROOT}members = ["crates/*"]\n\n[workspace.dependencies]\nshared = { path = "libs/shared" }\n\n[dependencies]\nnear = { path = "libs/near" }\n`,
        'crates/tool/Cargo.toml': member(
          'tool',
          '\n[target.\'cfg(unix)\'.dev-dependencies]\ndeep = { path = "../../libs/deep" }\n',
        ),
        'libs/near/Cargo.toml': member('near'),
        'libs/deep/Cargo.toml': member('deep'),
        'libs/shared/Cargo.toml': member('shared'),
        'libs/lost/Cargo.toml': member('lost'),
      }),
    ).toEqual([['libs/lost/Cargo.toml', 'not a member of the root workspace']]);
  });
});
