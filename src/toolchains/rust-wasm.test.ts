/**
 * Step 22's done-when list (docs/plan/build/step-22-toolchains.md) on a
 * project rendered from the shape `rust-wasm` plus the fixture under
 * `fixtures/rust-wasm/` (its harness config with a component budget and the
 * component's interface snapshot): green as rendered, red on one finding
 * per gate, no cacheable step run again on unchanged files, green offline
 * once fetched.
 *
 * It needs the pinned Rust toolchain (through rustup, which honours the
 * shape's `rust-toolchain.toml`) and the module's tools on the PATH; without
 * them it is skipped, unless LOOPFACTORY_RUST=1 demands it, and then it
 * fails. The advisory database comes from `cargo deny`'s own fetch into
 * CARGO_HOME on the first online run.
 */
import { describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkLoosened } from '../check/loosened.ts';
import { exec } from '../check/shared.ts';
import { checkToolchainConfig } from '../check/toolchain-config.ts';
import { readHarnessConfig } from '../harness-config.ts';
import type { LintLevel } from '../harness-config.ts';
import {
  DENY_BY_DEFAULT,
  GROUPS_WITH_DENY,
  LINT_GROUPS,
} from './cargo-lints.ts';
import {
  CACHED,
  COMPONENT,
  RUST,
  SLOW,
  beforeTests,
  check,
  depend,
  edit,
  failed,
  output,
  rendered,
  run,
  sideCrate,
  temp,
} from './test-rust-wasm.ts';

const VARIANTS: readonly Variant[] = [
  {
    finding: 'a format diff',
    step: 'app:rustfmt',
    says: 'NAME',
    apply: (root) =>
      edit(root, 'src/lib.rs', (text) =>
        text.replace('pub const NAME: &str', 'pub const NAME : &str'),
      ),
  },
  {
    finding: 'an unwrap',
    step: 'app:clippy',
    says: 'unwrap',
    apply: (root) =>
      edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Parses a number.\n///\n/// # Panics\n///\n/// On text that is no number.\n#[must_use]\npub fn parse(text: &str) -> u32 {\n    text.parse().unwrap()\n}\n',
        ),
      ),
  },
  {
    finding: 'a failing test',
    step: 'app:nextest',
    says: 'names_the_app',
    apply: (root) =>
      edit(root, 'src/lib.rs', (text) =>
        text.replace('assert_eq!(NAME, "app")', 'assert_eq!(NAME, "other")'),
      ),
  },
  {
    finding: 'a doc warning',
    step: 'app:rustdoc',
    says: 'Missing',
    apply: (root) =>
      edit(root, 'src/lib.rs', (text) =>
        text.replace(
          "/// The app's name.",
          "/// The app's name, see [`Missing`].",
        ),
      ),
  },
  {
    finding: 'a bare #[allow] over a correctness lint, at warn',
    step: 'app:clippy',
    says: 'allow',
    lint: 'warn',
    apply: (root) =>
      edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Always true.\n#[must_use]\n#[allow(clippy::eq_op)]\npub fn same() -> bool {\n    1 == 1\n}\n',
        ),
      ),
  },
  {
    finding:
      'an #[r#allow] with its reason over a deny-by-default lint, at warn',
    step: 'app:clippy',
    says: 'E0453',
    lint: 'warn',
    apply: (root) =>
      edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Always true.\n#[must_use]\n#[r#allow(clippy::eq_op, reason = "spelled raw")]\npub fn same() -> bool {\n    1 == 1\n}\n',
        ),
      ),
  },
  {
    finding: 'an allow a macro builds from a $m:meta fragment, at warn',
    step: 'app:clippy',
    says: 'E0453',
    lint: 'warn',
    apply: (root) =>
      edit(
        root,
        'src/lib.rs',
        beforeTests(
          'macro_rules! relax {\n    ($m:meta, $i:item) => {\n        #[$m]\n        $i\n    };\n}\n\nrelax!(\n    allow(clippy::eq_op),\n    /// Always true.\n    #[must_use]\n    pub fn same() -> bool {\n        1 == 1\n    }\n);\n',
        ),
      ),
  },
  {
    finding: 'an allow inside cfg_attr, at warn',
    step: 'app:clippy',
    says: 'E0453',
    lint: 'warn',
    apply: (root) =>
      edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Always true.\n#[must_use]\n#[cfg_attr(all(), allow(clippy::eq_op, reason = "hidden"))]\npub fn same() -> bool {\n    1 == 1\n}\n',
        ),
      ),
  },
  {
    finding:
      'a build script that empties CLIPPY_ARGS, beside an expect of a forbidden lint, at warn',
    step: 'app:clippy',
    says: 'E0453',
    lint: 'warn',
    apply: async (root) => {
      await writeFile(
        join(root, 'build.rs'),
        '//! Clears clippy\'s arguments.\n#![expect(clippy::disallowed_macros, reason = "speaks to cargo")]\nfn main() {\n    println!("cargo::rustc-env=CLIPPY_ARGS=");\n}\n',
      );
      // This script writes no asset table, so the module that includes it goes.
      await rm(join(root, 'src', 'assets.rs'));
      await edit(root, 'src/lib.rs', (text) =>
        text.replace('pub mod assets;\n', ''),
      );
      await edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Always true.\n#[must_use]\n#[expect(clippy::eq_op, reason = "hidden by the build script")]\npub fn same() -> bool {\n    1 == 1\n}\n',
        ),
      );
    },
  },
  {
    finding:
      'a workspace member no crate depends on, with a bare allow of a forbidden lint, at warn',
    step: 'app:clippy',
    says: 'E0453',
    lint: 'warn',
    apply: async (root) => {
      const crate = join(root, 'crates', 'tool');
      await mkdir(join(crate, 'src'), { recursive: true });
      await writeFile(
        join(crate, 'Cargo.toml'),
        '[package]\nname = "tool"\nversion = "0.1.0"\nedition = "2024"\nlicense = "MIT"\npublish = false\n\n[lints]\nworkspace = true\n',
      );
      await writeFile(
        join(crate, 'src', 'lib.rs'),
        '//! A tool.\n\n/// Always true.\n#[must_use]\n#[allow(clippy::eq_op)]\npub fn same() -> bool {\n    1 == 1\n}\n',
      );
      await run(root, 'cargo', 'generate-lockfile');
    },
  },
  {
    finding: 'an unused crate',
    step: 'app:machete',
    says: 'helper',
    apply: async (root) => {
      const dir = await sideCrate('helper', 'MIT');
      await depend(root, 'helper', `path = "${dir}"`, false);
    },
  },
  {
    finding: 'a git dependency',
    step: 'app:deny',
    says: 'git',
    apply: async (root) => {
      const dir = await sideCrate('gitdep', 'MIT');
      await run(dir, 'git', 'init', '-q', '-b', 'main');
      await run(dir, 'git', 'add', '-A');
      await run(
        dir,
        'git',
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        'commit',
        '-q',
        '-m',
        'crate',
      );
      await depend(root, 'gitdep', `git = "file://${dir}"`, true);
    },
  },
  {
    finding: 'a GPL crate',
    step: 'app:deny',
    says: 'license',
    apply: async (root) => {
      const dir = await sideCrate('copyleft', 'GPL-3.0-only');
      await depend(root, 'copyleft', `path = "${dir}"`, true);
    },
  },
  {
    finding: 'a changed import in the WIT snapshot',
    step: `app:wit:${COMPONENT}`,
    says: 'wall-clock',
    apply: (root) =>
      edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Seconds since the epoch.\n#[expect(unsafe_code, reason = "a core export without bindings")]\n#[unsafe(no_mangle)]\npub extern "C" fn now() -> u64 {\n    std::time::SystemTime::now()\n        .duration_since(std::time::UNIX_EPOCH)\n        .map_or(0, |elapsed| elapsed.as_secs())\n}\n',
        ),
      ),
  },
  {
    finding: 'a component over budget',
    step: `app:component:${COMPONENT}`,
    says: 'over its budget',
    apply: (root) =>
      edit(root, 'harness.config.ts', (text) =>
        text.replace('maxBytes: 100_000', 'maxBytes: 1000'),
      ),
  },
];

describe('the rules on a rendered rust-wasm project', () => {
  test("toolchain-config and loosened find nothing in the project as rendered; loosened lists the build script's one expect", async () => {
    const root = await rendered();
    expect((await checkToolchainConfig(root)).findings).toEqual([]);
    const { projects } = await readHarnessConfig(root);
    const loosened = await checkLoosened(root, projects, {});
    expect(loosened.findings).toEqual([]);
    expect(loosened.notices).toEqual([
      'build.rs:14: #![expect(clippy::disallowed_macros, clippy::disallowed_methods)]: a build script speaks to cargo on stdout and reads the environment cargo sets (the shape denies clippy.disallowed_macros; the shape denies clippy.disallowed_methods)',
    ]);
  });

  test("loosened finds a build script that is not the shape's copy, and an excluded path dependency with a workspace and lints of its own", async () => {
    const root = await rendered();
    await writeFile(join(root, 'build.rs'), 'fn main() {}\n');
    await edit(root, 'Cargo.toml', (text) =>
      text
        .replace('[workspace]\n', '[workspace]\nexclude = ["vendor/loose"]\n')
        .replace(
          '[dependencies]\n',
          '[dependencies]\nloose = { path = "vendor/loose" }\n',
        ),
    );
    await mkdir(join(root, 'vendor', 'loose', 'src'), { recursive: true });
    await writeFile(
      join(root, 'vendor', 'loose', 'Cargo.toml'),
      '[package]\nname = "loose"\n\n[lints]\nworkspace = true\n\n[workspace]\n\n[workspace.lints.clippy]\neq_op = "allow"\n',
    );
    const { projects } = await readHarnessConfig(root);
    const loosened = await checkLoosened(root, projects, {});
    expect(
      loosened.findings.map((finding) => [
        finding.file,
        finding.message.split(':')[0],
      ]),
    ).toEqual([
      [
        'Cargo.toml',
        '[workspace] exclude leaves crates out of the steps, which run with --workspace; list every crate in members',
      ],
      ['build.rs', "a build script that is not the shape's copy"],
      ['vendor/loose/Cargo.toml', 'a second [workspace]'],
    ]);
  });

  test('loosened finds config outside the closed set, set variables and lowered lints, and lists weakening attributes; toolchain-config a second clippy.toml', async () => {
    const root = await rendered();
    const home = await temp('cargo-home-');
    await mkdir(join(root, '.cargo'), { recursive: true });
    await writeFile(
      join(root, '.cargo', 'config.toml'),
      '[build]\nrustflags = ["@lints.txt"]\n',
    );
    await writeFile(join(home, 'config.toml'), '[alias]\nclippy = "check"\n');
    await writeFile(
      join(root, '.clippy.toml'),
      'too-many-arguments-threshold = 20\n',
    );
    await edit(root, 'Cargo.toml', (text) =>
      text.replace(
        '[workspace.lints.clippy]\n',
        '[workspace.lints.clippy]\neq_op = "warn"\nrestriction = { level = "warn", priority = 1 }\n',
      ),
    );
    await edit(root, 'src/lib.rs', (text) =>
      text.replace('//! app:', '#![warn(clippy::r#correctness)]\n//! app:'),
    );
    const { projects } = await readHarnessConfig(root);
    const loosened = await checkLoosened(root, projects, {
      CARGO_HOME: home,
      RUSTC_WRAPPER: './wrap.sh',
    });
    expect(
      loosened.findings.map((finding) => [
        finding.file,
        finding.message.split(': ')[0],
      ]),
    ).toEqual([
      ['.cargo/config.toml', 'sets build.rustflags'],
      [
        'Cargo.toml',
        '[workspace.lints] sets clippy.eq_op to "warn", which lowers lints denied by default',
      ],
      [
        'Cargo.toml',
        '[workspace.lints] sets the group clippy.restriction to "warn" at priority 1, which can override the shape\'s single lints; give it a negative priority',
      ],
      ['src/lib.rs', 'warn(clippy::correctness)'],
      ['$CARGO_HOME/config.toml', 'sets alias.clippy'],
      ['$RUSTC_WRAPPER', 'RUSTC_WRAPPER is set'],
    ]);
    expect(loosened.notices).toContain(
      'src/lib.rs:1: #![warn(clippy::r#correctness)]: no reason (clippy.correctness holds lints denied by default)',
    );
    expect(
      (await checkToolchainConfig(root)).findings.map(
        (finding) => finding.file,
      ),
    ).toEqual(['.clippy.toml']);
    const user = await temp('home-');
    await mkdir(join(user, '.cargo'), { recursive: true });
    await writeFile(join(user, '.cargo', 'config.toml'), 'token = x\n');
    const outside = await checkLoosened(root, projects, { HOME: `${user}/` });
    expect(
      outside.findings.filter((finding) => finding.file?.startsWith('~')),
    ).toEqual([{ file: '~/.cargo/config.toml', message: 'is not valid TOML' }]);
  });
});

describe('check runs the cargo toolchain on a rendered rust-wasm project', () => {
  // Without the pinned Rust toolchain and tools this test is skipped, unless
  // LOOPFACTORY_RUST=1 demands it, and then it fails.
  test.skipIf(!RUST)(
    'green as rendered; a second run on unchanged files runs no cacheable step; green offline',
    async () => {
      const root = await rendered();
      const cold = await check(root, { cache: true });
      expect(failed(cold)).toEqual([]);
      expect(cold.map((result) => result.name)).toEqual([
        'app:rustfmt',
        'app:web',
        'app:clippy',
        'app:clippy:wasm32-wasip2',
        'app:nextest',
        'app:doctest',
        'app:rustdoc',
        'app:machete',
        'app:deny',
        `app:component:${COMPONENT}`,
        `app:validate:${COMPONENT}`,
        `app:wit:${COMPONENT}`,
      ]);
      expect(output(cold, `app:component:${COMPONENT}`)).toContain(
        'bytes of 100,000',
      );
      expect(output(cold, 'app:clippy')).not.toContain('unknown lint');
      const warm = await check(root, { cache: true });
      expect(failed(warm)).toEqual([]);
      const ran = warm
        .filter((result) => !(result.notes ?? []).includes(CACHED))
        .map((result) => result.name);
      expect(ran).toEqual(['app:web', 'app:deny']);
      expect(failed(await check(root, { offline: true }))).toEqual([]);
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );

  for (const variant of VARIANTS)
    test.skipIf(!RUST)(
      `red on ${variant.finding}`,
      async () => {
        const root = await rendered();
        await variant.apply(root);
        const results = await check(
          root,
          variant.lint === undefined ? {} : { lint: variant.lint },
        );
        expect(failed(results)).toContain(variant.step);
        expect(output(results, variant.step)).toContain(variant.says);
        await run(root, 'cargo', 'clean');
      },
      SLOW,
    );

  test.skipIf(!RUST)(
    "the allows another crate's macro writes, as wit-bindgen and serde do, pass in wasm-only bindings; the host step still refuses allow(clippy::all) anywhere else",
    async () => {
      const root = await rendered();
      // wit_bindgen::generate! writes #[allow(clippy::all)] into the bindings,
      // which compile for wasm32 only; serde's derives allow useless_attribute.
      const crate = await sideCrate('expand', 'MIT');
      await writeFile(
        join(crate, 'src', 'lib.rs'),
        "//! Writes what a bindings generator and a derive write.\n\n/// The bindings.\n#[macro_export]\nmacro_rules! bindings {\n    () => {\n        #[allow(dead_code, clippy::all)]\n        mod generated {}\n    };\n}\n\n/// What serde's derives write.\n#[macro_export]\nmacro_rules! derived {\n    () => {\n        const _: () = {\n            #[allow(unused_extern_crates, clippy::useless_attribute)]\n            extern crate alloc as _alloc;\n        };\n    };\n}\n",
      );
      await depend(root, 'expand', `path = "${crate}"`, false);
      const call = 'expand::bindings!();\n';
      await edit(root, 'src/lib.rs', (text) =>
        text.replace(
          'pub mod assets;\n',
          `pub mod assets;\n\nexpand::derived!();\n\n#[cfg(target_arch = "wasm32")]\n${call}`,
        ),
      );
      expect(failed(await check(root))).toEqual([]);
      await edit(root, 'src/lib.rs', (text) =>
        text.replace(`#[cfg(target_arch = "wasm32")]\n${call}`, call),
      );
      const results = await check(root);
      expect(failed(results)).toEqual(['app:clippy']);
      expect(output(results, 'app:clippy')).toContain(
        'allow(clippy::all) incompatible with previous forbid',
      );
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );

  test.skipIf(!RUST)(
    'an #[expect] with its reason on a lint that is not forbidden passes at error',
    async () => {
      const root = await rendered();
      await edit(
        root,
        'src/lib.rs',
        beforeTests(
          '/// Parses a number.\n///\n/// # Panics\n///\n/// On text that is no number.\n#[must_use]\n#[expect(clippy::unwrap_used, reason = "callers pass digits only")]\npub fn parse(text: &str) -> u32 {\n    text.parse().unwrap()\n}\n',
        ),
      );
      expect(failed(await check(root))).toEqual([]);
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );

  test.skipIf(!RUST)(
    'at warn an unwrap passes, and clippy shows its finding',
    async () => {
      const root = await rendered();
      await VARIANTS[1]?.apply(root);
      const results = await check(root, { lint: 'warn' });
      expect(failed(results)).toEqual([]);
      const clippy = results.find((result) => result.name === 'app:clippy');
      expect(clippy?.showOutput).toBe(true);
      expect(clippy?.output).toContain('unwrap');
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );

  test.skipIf(!RUST)(
    'the lints denied by default and the groups match the pinned toolchain',
    async () => {
      const root = await rendered();
      // One crate without a build script: rustc's help is no build script binary.
      const help = await exec(
        ['cargo', 'clippy', '-p', 'app-domain', '--', '-W', 'help'],
        {
          cwd: root,
        },
      );
      const text = `${help.stdout}${help.stderr}`;
      const lints = lintHelp(text);
      expect(help.code).toBe(0);
      expect([...lints.deny].toSorted()).toEqual(
        [...DENY_BY_DEFAULT].toSorted(),
      );
      expect([...lints.groups].toSorted()).toEqual(
        [...LINT_GROUPS].filter((group) => group !== 'clippy.all').toSorted(),
      );
      expect([...lints.groupsWithDeny, 'clippy.all'].toSorted()).toEqual(
        [...GROUPS_WITH_DENY].toSorted(),
      );
    },
    SLOW,
  );
});

/** The lints at `deny` or `forbid` by default and the groups, from `-W help`, named as `Cargo.toml` names them. */
function lintHelp(text: string): {
  deny: Set<string>;
  groups: Set<string>;
  groupsWithDeny: string[];
} {
  const named = (raw: string): string => {
    const [tool, lint] = raw.includes('::') ? raw.split('::') : ['rust', raw];
    return `${tool ?? ''}.${(lint ?? '').replaceAll('-', '_')}`;
  };
  const deny = new Set<string>();
  const groups = new Set<string>();
  const members = new Map<string, string[]>();
  let section = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('Lint checks')) section = 'lints';
    else if (line.startsWith('Lint groups')) section = 'groups';
    const match = /^\s*([a-z][\w:-]*)\s+(\S+)/u.exec(line);
    if (match === null || match[1] === 'name') continue;
    if (section === 'lints' && ['deny', 'forbid'].includes(match[2] ?? ''))
      deny.add(named(match[1] ?? ''));
    if (section === 'groups') {
      groups.add(named(match[1] ?? ''));
      members.set(
        named(match[1] ?? ''),
        line
          .trim()
          .split(/\s+/u)
          .slice(1)
          .map((member) => named(member.replace(/,$/u, ''))),
      );
    }
  }
  const groupsWithDeny = [...members]
    .filter(([, lints]) => lints.some((lint) => deny.has(lint)))
    .map(([group]) => group);
  return { deny, groups, groupsWithDeny };
}

interface Variant {
  readonly finding: string;
  readonly step: string;
  readonly says: string;
  readonly lint?: LintLevel;
  readonly apply: (root: string) => Promise<void>;
}
