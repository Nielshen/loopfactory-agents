import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { rustApps } from './rust-apps.ts';

const PACKAGE = (name: string, rest = ''): string =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\n${rest}`;

/** A repo of the given files; the apps found in it. */
async function apps(
  files: Record<string, string>,
): Promise<
  { dir: string; crates: readonly string[]; sources: readonly string[] }[]
> {
  const root = await testTempDir('rust-apps-');
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }),
  );
  return rustApps(root, Object.keys(files).toSorted());
}

describe('rust apps', () => {
  test('an app reaches its path dependencies wherever they lie: outside its workspace, in an excluded crate with a workspace of its own, through workspace = true and through a patch', async () => {
    const found = await apps({
      'Cargo.toml':
        '[workspace]\nmembers = ["apps/*"]\nexclude = ["vendor/binder"]\n[workspace.dependencies]\nkit = { path = "crates/kit" }\n[patch.crates-io]\nserde = { path = "vendor/serde" }\n',
      'apps/notes/Cargo.toml': PACKAGE(
        'notes',
        '[dependencies]\nkit.workspace = true\nbinder = { path = "../../vendor/binder" }\nserde = "1"\n[target.\'cfg(target_arch = "wasm32")\'.dependencies]\nlib = { path = "../../../libs/lib" }\n[dev-dependencies]\nprobe = { path = "../../tools/probe" }\n',
      ),
      'apps/notes/app.toml': 'schema = 1\n',
      'apps/notes/src/lib.rs': '',
      'crates/kit/Cargo.toml': PACKAGE(
        'kit',
        '[build-dependencies]\nbuilder = { path = "../builder" }\n',
      ),
      'crates/kit/src/lib.rs': '',
      'crates/builder/Cargo.toml': PACKAGE('builder'),
      'crates/builder/src/lib.rs': '',
      'crates/unused/Cargo.toml': PACKAGE('unused'),
      'crates/unused/src/lib.rs': '',
      'vendor/binder/Cargo.toml': PACKAGE('binder', '[workspace]\n'),
      'vendor/binder/src/lib.rs': '',
      'vendor/serde/Cargo.toml': PACKAGE('serde'),
      'vendor/serde/src/lib.rs': '',
      'tools/probe/Cargo.toml': PACKAGE('probe'),
      'tools/probe/src/lib.rs': '',
    });
    expect(found.map((app) => [app.dir, [...app.crates].toSorted()])).toEqual([
      [
        'apps/notes',
        [
          'apps/notes',
          'crates/builder',
          'crates/kit',
          'vendor/binder',
          'vendor/serde',
        ],
      ],
    ]);
  });

  test('a standalone app reaches a path dependency outside it; [workspace.package] alone makes a workspace root', async () => {
    const found = await apps({
      'Cargo.toml':
        '[workspace.package]\nedition = "2024"\n[workspace.dependencies]\nkit = { path = "crates/kit" }\n',
      'apps/notes/Cargo.toml': PACKAGE(
        'notes',
        '[dependencies]\nkit = { workspace = true }\nbinder = { path = "../../libs/binder" }\n',
      ),
      'apps/notes/app.toml': 'schema = 1\n',
      'crates/kit/Cargo.toml': PACKAGE('kit'),
      'libs/binder/Cargo.toml': PACKAGE('binder'),
      'libs/binder/src/lib.rs': '',
    });
    expect([...(found[0]?.crates ?? [])].toSorted()).toEqual([
      'apps/notes',
      'crates/kit',
      'libs/binder',
    ]);
  });

  test("sources: a crate's tests, benches, examples and test data and its cfg(test) modules aside; a module named tests without cfg(test) and a fixtures module under src count", async () => {
    const found = await apps({
      'Cargo.toml': PACKAGE(
        'app',
        '[dependencies]\nfx = { path = "crates/fixtures" }\n',
      ),
      'app.toml': 'schema = 1\n',
      'build.rs': '',
      'src/lib.rs':
        '#[cfg(test)]\nmod tests;\npub mod checks;\nmod fixtures;\n',
      'src/tests.rs': '',
      'src/tests/helper.rs': '',
      'src/checks.rs': '#[cfg(test)]\nmod unit;\npub mod tests;\n',
      'src/checks/unit.rs': '',
      'src/checks/tests.rs': '',
      'src/fixtures/mod.rs': '',
      'tests/api.rs': '',
      'benches/b.rs': '',
      'examples/e.rs': '',
      'fixtures/f.rs': '',
      'crates/fixtures/Cargo.toml': PACKAGE('fx'),
      'crates/fixtures/src/lib.rs': '',
      'crates/fixtures/tests/t.rs': '',
    });
    expect(found[0]?.sources).toEqual([
      'build.rs',
      'crates/fixtures/src/lib.rs',
      'src/checks.rs',
      'src/checks/tests.rs',
      'src/fixtures/mod.rs',
      'src/lib.rs',
    ]);
  });

  test("no app: app.toml without Cargo.toml, inside a crate's test data, or in another project's fixtures; an app below a directory named fixtures of a workspace still is one", async () => {
    const found = await apps({
      'web/app.toml': 'schema = 1\n',
      'Cargo.toml': '[workspace]\nmembers = ["apps/fixtures/notes"]\n',
      'apps/fixtures/notes/Cargo.toml': PACKAGE('notes'),
      'apps/fixtures/notes/app.toml': 'schema = 1\n',
      'crates/kit/Cargo.toml': PACKAGE('kit'),
      'crates/kit/tests/app/Cargo.toml': PACKAGE('fixture-app'),
      'crates/kit/tests/app/app.toml': 'schema = 1\n',
    });
    expect(found.map((app) => app.dir)).toEqual(['apps/fixtures/notes']);
    const fixtures = await apps({
      'package.json': '{}\n',
      'src/check/fixtures/app/Cargo.toml': PACKAGE('app'),
      'src/check/fixtures/app/app.toml': 'schema = 1\n',
    });
    expect(fixtures).toEqual([]);
  });
});
