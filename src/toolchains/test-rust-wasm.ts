/**
 * Helpers of the rust-wasm fixture tests: a git repo rendered from the
 * shape `rust-wasm` plus `fixtures/rust-wasm/`, `check`'s toolchain run on
 * it, and whether the pinned Rust toolchain and the module's tools answer
 * (`RUST`; LOOPFACTORY_RUST=1 demands them).
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { readHarnessConfig } from '../harness-config.ts';
import type { LintLevel } from '../harness-config.ts';
import { harnessFacts } from '../harness-facts.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { project, shape } from '../shape.ts';
import { renderProject } from '../stubs.ts';
import { RUST_CHANNEL, cargo } from './cargo.ts';
import { runToolchains } from './runner.ts';
import type { StepResult } from './runner.ts';

const FIXTURE = join(import.meta.dir, 'fixtures', 'rust-wasm');
export const COMPONENT = 'target/wasm32-wasip2/release/app.wasm';
export const CACHED = 'passed before on these files (--no-cache runs it)';
export const SLOW = 600_000;

const MISSING =
  process.env.LOOPFACTORY_RUST === '1' ? undefined : await rustMissing();

if (MISSING !== undefined)
  process.stderr.write(`rust-wasm fixture skipped: ${MISSING}\n`);

export const RUST = MISSING === undefined;

/**
 * Why the pinned toolchain or a tool of the module does not answer in a
 * rendered project; undefined when all of them do.
 */
async function rustMissing(): Promise<string | undefined> {
  const root = await rendered();
  const rustc = await exec(['rustc', '--version'], { cwd: root });
  if (rustc.code !== 0 || !rustc.stdout.includes(RUST_CHANNEL))
    return `rustc ${RUST_CHANNEL} does not answer: ${rustc.stdout}${rustc.stderr}`.trim();
  const needed = cargo.tools.filter(
    (tool) => !['cargo-llvm-cov', 'cargo-mutants'].includes(tool.name),
  );
  const answers = await Promise.all(
    needed.map(async (tool) => ({
      tool,
      result: await exec([...tool.versionCommand], { cwd: root }),
    })),
  );
  const wrong = answers.filter(
    ({ tool, result }) =>
      result.code !== 0 || !result.stdout.includes(tool.version),
  );
  return wrong.length === 0
    ? undefined
    : `not at their pinned versions: ${wrong.map(({ tool }) => `${tool.name} ${tool.version}`).join(', ')}`;
}

export async function check(
  root: string,
  options: { lint?: LintLevel; cache?: boolean; offline?: boolean } = {},
): Promise<StepResult[]> {
  const { projects } = await readHarnessConfig(root);
  return runToolchains(root, {
    projects: projects ?? [],
    lint: options.lint ?? 'error',
    include: () => true,
    cache: options.cache ?? false,
    ci: false,
    offline: options.offline ?? false,
    env: process.env,
  });
}

export function failed(results: readonly StepResult[]): string[] {
  return results
    .filter((result) => result.code !== 0)
    .map((result) => result.name);
}

export function output(results: readonly StepResult[], name: string): string {
  const found = results.find((result) => result.name === name);
  return `${found?.output ?? ''}${(found?.notes ?? []).join('\n')}`;
}

export async function depend(
  root: string,
  name: string,
  source: string,
  used: boolean,
): Promise<void> {
  await edit(root, 'Cargo.toml', (text) =>
    text.replace(
      '[dependencies]\n',
      `[dependencies]\n${name} = { ${source}, version = "=0.1.0" }\n`,
    ),
  );
  if (used)
    await edit(root, 'src/lib.rs', beforeTests(`pub use ${name}::VALUE;\n`));
  await run(root, 'cargo', 'generate-lockfile');
}

/** A crate beside the project, as a dependency would be fetched. */
export async function sideCrate(
  name: string,
  licence: string,
): Promise<string> {
  const dir = join(await temp(`crate-${name}-`), name);
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(
    join(dir, 'Cargo.toml'),
    `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\nlicense = "${licence}"\n\n[workspace]\n`,
  );
  await writeFile(
    join(dir, 'src', 'lib.rs'),
    '//! A dependency.\n\n/// A value.\npub const VALUE: u32 = 1;\n',
  );
  return dir;
}

/** A git repo with the shape's project at its root and the fixture over it. */
export async function rendered(): Promise<string> {
  const root = await temp('rust-wasm-');
  const entry = project('app', shape('rust-wasm'));
  const files = await renderProject(
    {
      app: 'app',
      product: {
        summary: 'A fixture app',
        domain: 'testing',
        dataBoundary: 'public',
        owner: 'example',
      },
      projects: [entry],
      sha: '0'.repeat(40),
      harness: await harnessFacts(),
    },
    entry,
  );
  for (const [path, content] of files) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await cp(FIXTURE, root, { recursive: true });
  await run(root, 'git', 'init', '-q', '-b', 'main');
  await run(root, 'git', 'add', '-A');
  await run(
    root,
    'git',
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '-m',
    'rendered',
  );
  return root;
}

export async function edit(
  root: string,
  path: string,
  change: (text: string) => string,
): Promise<void> {
  const file = join(root, path);
  await writeFile(file, change(await readFile(file, 'utf8')));
}

/** Code before the test module, so `items_after_test_module` stays quiet. */
export function beforeTests(code: string): (text: string) => string {
  return (text) => text.replace('#[cfg(test)]', `${code}\n#[cfg(test)]`);
}

export async function temp(prefix: string): Promise<string> {
  return testTempDir(prefix);
}

export async function run(root: string, ...command: string[]): Promise<string> {
  const result = await exec(command, { cwd: root });
  if (result.code !== 0)
    throw new Error(`${command.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
