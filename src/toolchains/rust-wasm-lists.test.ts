/**
 * The lint set, the `disallowed-*` lists and the bans of the shape
 * `rust-wasm` on a rendered project (docs/guides/rust.md): every lint name
 * is known at the pinned toolchain; every disallowed entry fails at `warn`
 * and at `error`, each crate by the `clippy.toml` nearest to its manifest;
 * the HTTP frame and the bindings outside the component crate fail
 * `cargo deny`, directly or through a crate that carries them; the
 * shape's build script passes every gate. Like `rust-wasm.test.ts`, it
 * needs the pinned toolchain and tools, or is skipped.
 */
import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { shapeFile } from '../check/toolchain-config.ts';
import type { LintLevel } from '../harness-config.ts';
import { SHAPES_DIR } from '../harness-facts.ts';
import { cargoSteps } from './cargo.ts';
import {
  RUST,
  SLOW,
  check,
  edit,
  failed,
  rendered,
  run,
  sideCrate,
} from './test-rust-wasm.ts';

/** How a fixture uses each entry of the shape's lists, as a statement or a parameter type. */
const USES: Readonly<Record<string, string>> = {
  'std::time::SystemTime::now': 'drop(std::time::SystemTime::now());',
  'std::time::Instant::now': 'drop(std::time::Instant::now());',
  'std::env::var': 'drop(std::env::var("A"));',
  'std::env::var_os': 'drop(std::env::var_os("A"));',
  'std::env::vars': 'drop(std::env::vars());',
  'std::env::args': 'drop(std::env::args());',
  'std::env::args_os': 'drop(std::env::args_os());',
  'std::thread::spawn': 'drop(std::thread::spawn(|| ()));',
  'std::thread::sleep': 'std::thread::sleep(std::time::Duration::ZERO);',
  'std::process::exit': 'std::process::exit(0);',
  'std::process::Command': 'std::process::Command',
  'std::fs::File': 'std::fs::File',
  'std::net::TcpStream': 'std::net::TcpStream',
  'std::net::TcpListener': 'std::net::TcpListener',
  'std::net::UdpSocket': 'std::net::UdpSocket',
  'std::sync::LazyLock': 'std::sync::LazyLock<u8>',
  'std::sync::OnceLock': 'std::sync::OnceLock<u8>',
  'std::cell::LazyCell': 'std::cell::LazyCell<u8>',
  'std::cell::OnceCell': 'std::cell::OnceCell<u8>',
  'std::rc::Rc': 'std::rc::Rc<u8>',
  'std::cell::RefCell': 'std::cell::RefCell<u8>',
  'std::collections::HashMap': 'std::collections::HashMap<u8, u8>',
  'std::collections::HashSet': 'std::collections::HashSet<u8>',
  'std::print': 'print!("a");',
  'std::println': 'println!("a");',
  'std::eprint': 'eprint!("a");',
  'std::eprintln': 'eprintln!("a");',
  'std::dbg': 'dbg!(1);',
};
const KINDS = ['methods', 'types', 'macros'] as const;
const ORDERED = ['std::collections::HashMap', 'std::collections::HashSet'];
const SEND = ['std::rc::Rc', 'std::cell::RefCell'];
/** The members with lists of their own: what each adds to the shared entries, and what it lacks. */
const MEMBERS: Readonly<
  Record<string, { readonly adds: readonly string[]; readonly lacks: string }>
> = {
  domain: { adds: ORDERED, lacks: 'std::rc::Rc' },
  api: { adds: ORDERED, lacks: 'std::cell::RefCell' },
  kit: { adds: SEND, lacks: 'std::collections::HashMap' },
};

/** The paths of a `clippy.toml`'s disallowed lists, by kind. */
async function lists(
  config: string,
): Promise<Record<(typeof KINDS)[number], string[]>> {
  const parsed = Bun.TOML.parse(
    (await shapeFile('rust-wasm', config, 'app')) ?? '',
  ) as Record<string, { path: string }[] | undefined>;
  const paths = (kind: string): string[] =>
    (parsed[`disallowed-${kind}`] ?? []).map((entry) => entry.path);
  return {
    methods: paths('methods'),
    types: paths('types'),
    macros: paths('macros'),
  };
}

/** A library using `methods` and `macros` in one function and each of `types` as a parameter. */
function fixture(calls: readonly string[], types: readonly string[]): string {
  const body = calls.map((path) => `    ${USES[path] ?? ''}`).join('\n');
  const params = types
    .map(
      (path, index) =>
        `/// A parameter.\npub fn takes_${index}(_: Option<&${USES[path] ?? ''}>) {}\n`,
    )
    .join('\n');
  return `//! Fixtures.\n\n/// Every call.\npub fn calls() {\n${body}\n}\n\n${params}`;
}

/** The project as a workspace with `crates/<name>` members holding the shape's member configs. */
async function withMembers(
  root: string,
  libs: Readonly<Record<string, string>>,
): Promise<void> {
  await edit(root, 'Cargo.toml', (text) =>
    text.replace('[workspace]\n', '[workspace]\nmembers = ["crates/*"]\n'),
  );
  for (const [name, lib] of Object.entries(libs)) {
    const crate = join(root, 'crates', name);
    await mkdir(join(crate, 'src'), { recursive: true });
    await writeFile(
      join(crate, 'Cargo.toml'),
      `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\nlicense = "MIT"\npublish = false\n\n[dependencies]\n\n[lints]\nworkspace = true\n`,
    );
    await writeFile(join(crate, 'src', 'lib.rs'), lib);
    const config = await shapeFile(
      'rust-wasm',
      `crates/${name}/clippy.toml`,
      'app',
    );
    if (config !== undefined)
      await writeFile(join(crate, 'clippy.toml'), config);
  }
}

/** Clippy as `check` runs it at `lint`, going on past a failed crate. */
async function clippy(
  root: string,
  lint: LintLevel,
): Promise<{ code: number; text: string }> {
  const step = cargoSteps({
    path: '.',
    offline: false,
    ci: false,
    lint,
    artifacts: [],
  }).find((entry) => entry.name === 'clippy');
  const result = await exec([...(step?.command ?? []), '--keep-going'], {
    cwd: root,
    env: { ...process.env, ...step?.env },
  });
  return { code: result.code, text: `${result.stdout}${result.stderr}` };
}

/** `cargo deny … check bans` as the `deny` step runs it, offline. */
async function bans(root: string): Promise<{ code: number; text: string }> {
  const step = cargoSteps({
    path: '.',
    offline: true,
    ci: false,
    lint: 'error',
    artifacts: [],
  }).find((entry) => entry.name === 'deny');
  const result = await exec([...(step?.command ?? []), 'bans'], {
    cwd: root,
    env: { ...process.env, ...step?.env },
  });
  return { code: result.code, text: `${result.stdout}${result.stderr}` };
}

/** `<path> in <file>` for every disallowed-item error clippy printed. */
function reported(text: string): Set<string> {
  const found = new Set<string>();
  const pattern =
    /^error: use of a disallowed (?:method|type|macro) `([^`]+)`\n\s*--> ([^:]+):/gmu;
  for (const match of text.matchAll(pattern))
    found.add(`${match[1] ?? ''} in ${match[2] ?? ''}`);
  return found;
}

describe("the shape's lists", () => {
  test('every disallowed entry has a fixture use, and every member list keeps the root entries it does not replace', async () => {
    const root = await lists('clippy.toml');
    for (const kind of KINDS)
      for (const path of root[kind])
        expect(Object.hasOwn(USES, path)).toBe(true);
    for (const [name, { adds, lacks }] of Object.entries(MEMBERS)) {
      const member = await lists(`crates/${name}/clippy.toml`);
      for (const path of [...member.methods, ...member.types, ...member.macros])
        expect(Object.hasOwn(USES, path)).toBe(true);
      for (const path of adds) expect(member.types).toContain(path);
      expect(member.types).not.toContain(lacks);
    }
  });
});

describe('the lint set on a rendered rust-wasm project', () => {
  test.skipIf(!RUST)(
    "every lint the shape's Cargo.toml names is known at the pinned toolchain (-W help)",
    async () => {
      const root = await rendered();
      const known = new Set<string>();
      for (const command of [
        ['cargo', 'clippy', '--', '-W', 'help'],
        ['rustdoc', '-W', 'help'],
      ]) {
        const help = await exec(command, { cwd: root });
        expect(help.code).toBe(0);
        for (const line of `${help.stdout}${help.stderr}`.split('\n')) {
          const match =
            /^\s*([a-z][\w:-]*)\s+(?:allow|warn|deny|forbid)\s/u.exec(line);
          if (match !== null) known.add((match[1] ?? '').replaceAll('-', '_'));
        }
      }
      const manifest = Bun.TOML.parse(
        await readFile(join(root, 'Cargo.toml'), 'utf8'),
      ) as { workspace: { lints: Record<string, Record<string, unknown>> } };
      const groups = new Set(['rust_2018_idioms', 'clippy::pedantic']);
      const unknown = Object.entries(manifest.workspace.lints).flatMap(
        ([tool, lints]) =>
          Object.keys(lints)
            .map((name) => (tool === 'rust' ? name : `${tool}::${name}`))
            .filter((name) => !known.has(name) && !groups.has(name)),
      );
      expect(unknown).toEqual([]);
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );

  test.skipIf(!RUST)(
    'every disallowed entry fails at warn and at error, each crate by its nearest clippy.toml',
    async () => {
      const root = await rendered();
      const top = await lists('clippy.toml');
      await writeFile(
        join(root, 'src', 'uses.rs'),
        fixture(
          [...top.macros, ...top.methods],
          [...top.types, 'std::collections::HashMap'],
        ),
      );
      await edit(root, 'src/lib.rs', (text) =>
        text.replace('/// The app', 'pub mod uses;\n\n/// The app'),
      );
      const crates: Record<string, string> = {};
      for (const [name, { adds, lacks }] of Object.entries(MEMBERS))
        crates[name] = fixture(
          ['std::time::SystemTime::now'],
          [...adds, lacks],
        );
      await withMembers(root, crates);
      await run(root, 'cargo', 'generate-lockfile', '--offline');
      const want = new Set([
        ...[...top.methods, ...top.types, ...top.macros].map(
          (path) => `${path} in src/uses.rs`,
        ),
        ...Object.keys(MEMBERS).map(
          (name) => `std::time::SystemTime::now in crates/${name}/src/lib.rs`,
        ),
        ...Object.entries(MEMBERS).flatMap(([name, { adds }]) =>
          adds.map((path) => `${path} in crates/${name}/src/lib.rs`),
        ),
      ]);
      for (const lint of ['warn', 'error'] as const) {
        const result = await clippy(root, lint);
        expect(result.code).not.toBe(0);
        expect([...reported(result.text)].toSorted()).toEqual(
          [...want].toSorted(),
        );
      }
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );

  test.skipIf(!RUST)(
    "each crate the shape bans fails cargo deny in a crate beside the component; through the crates that bring it in the component's tree, it passes",
    async () => {
      const root = await rendered();
      const crates: Record<string, string> = {};
      // Leaves first: each crate's dependencies are made before it.
      const graph: readonly (readonly [string, readonly string[]])[] = [
        ['tower-service', []],
        ['tower-layer', []],
        ['http-body', []],
        ['http-body-util', ['http-body']],
        ['hyper', ['http-body']],
        [
          'axum-core',
          ['http-body', 'http-body-util', 'tower-layer', 'tower-service'],
        ],
        ['tower', ['tower-layer', 'tower-service']],
        [
          'axum',
          [
            'axum-core',
            'http-body',
            'http-body-util',
            'hyper',
            'tower',
            'tower-layer',
            'tower-service',
          ],
        ],
        ['wit-bindgen-rt', []],
        ['wit-bindgen-rust-macro', []],
        ['wit-bindgen', ['wit-bindgen-rt', 'wit-bindgen-rust-macro']],
        ['wasi', ['wit-bindgen', 'wit-bindgen-rt']],
        ['wasip2', ['wit-bindgen']],
        ['wasip3', ['wit-bindgen']],
        ['getrandom', ['wasi', 'wasip2', 'wasip3']],
        ['wstd', ['wasip2', 'wasip3']],
      ];
      const on = (names: readonly string[]): string =>
        names
          .map(
            (name) =>
              `${name} = { path = "${crates[name] ?? ''}", version = "=0.1.0" }\n`,
          )
          .join('');
      for (const [name, deps] of graph) {
        const dir = await sideCrate(name, 'MIT');
        await edit(dir, 'Cargo.toml', (text) =>
          text.replace(
            '[workspace]\n',
            `[dependencies]\n${on(deps)}\n[workspace]\n`,
          ),
        );
        crates[name] = dir;
      }
      const component = ['axum', 'getrandom', 'wstd'];
      await edit(root, 'Cargo.toml', (text) =>
        text.replace('[dependencies]\n', `[dependencies]\n${on(component)}`),
      );
      await edit(root, 'src/lib.rs', (text) =>
        text.replace(
          '/// The app',
          `${component.map((name) => `pub use ${name}::VALUE as ${name.toUpperCase()};`).join('\n')}\n\n/// The app`,
        ),
      );
      await withMembers(root, { kit: '//! The kit.\n' });
      await run(root, 'cargo', 'generate-lockfile', '--offline');
      const passed = await bans(root);
      expect(passed.text).toContain('bans ok');
      expect(passed.text).not.toContain('unused-wrapper');
      expect(passed.code).toBe(0);

      const banned = graph
        .map(([name]) => name)
        .filter((name) => name !== 'getrandom');
      await edit(root, 'crates/kit/Cargo.toml', (text) =>
        text.replace('[dependencies]\n', `[dependencies]\n${on(banned)}`),
      );
      await edit(
        root,
        'crates/kit/src/lib.rs',
        (text) =>
          `${text}\n${banned.map((name) => `pub use ${name.replaceAll('-', '_')}::VALUE as ${name.replaceAll('-', '_').toUpperCase()};`).join('\n')}\n`,
      );
      await run(root, 'cargo', 'generate-lockfile', '--offline');
      const refused = await bans(root);
      expect(refused.code).not.toBe(0);
      for (const name of banned)
        expect(refused.text).toContain(
          `direct parent 'kit = 0.1.0' of banned crate '${name} = 0.1.0'`,
        );
    },
    SLOW,
  );

  test.skipIf(!RUST)(
    "the shape's build script passes every gate at error, with web/dist",
    async () => {
      const root = await rendered();
      await writeFile(
        join(root, 'build.rs'),
        await readFile(
          join(SHAPES_DIR, 'rust-wasm', 'allowed', 'build.rs'),
          'utf8',
        ),
      );
      await mkdir(join(root, 'web', 'dist', 'assets'), { recursive: true });
      await writeFile(
        join(root, 'web', 'dist', 'index.html'),
        '<!doctype html>\n',
      );
      await writeFile(
        join(root, 'web', 'dist', 'assets', 'app.js.map'),
        '{}\n',
      );
      expect(failed(await check(root, { lint: 'error' }))).toEqual([]);
      await run(root, 'cargo', 'clean');
    },
    SLOW,
  );
});
