/**
 * The installed harness as a product sees it: its version (the git tag
 * without `v`, from `.claude-plugin/plugin.json`), its GitHub repo, the
 * registry it is published to, the tool versions it pins, and the shape
 * files under `shapes/` that render a product's stubs.
 */
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { exec, isRecord } from './check/shared.ts';

/** The harness's package name: a product depends on it and imports its subpaths. */
export const HARNESS_PACKAGE = '@nielshen/loopfactory';
/** The scope of `HARNESS_PACKAGE`, which a product's `bunfig.toml` maps to the registry. */
export const HARNESS_SCOPE = HARNESS_PACKAGE.slice(
  0,
  HARNESS_PACKAGE.indexOf('/'),
);
const HARNESS_ROOT = join(import.meta.dir, '..');
export const SHAPES_DIR = join(HARNESS_ROOT, 'shapes');
const FULL_SHA = /^[0-9a-f]{40}$/;
/** A dropping network must not hold `check`: then the tag counts as not resolvable. */
const LS_REMOTE_TIMEOUT_MS = 5000;

/** The version, repo and pinned tool versions of the installed harness. */
export async function harnessFacts(): Promise<HarnessFacts> {
  const [plugin, manifest] = await Promise.all([
    readJson(join(HARNESS_ROOT, '.claude-plugin', 'plugin.json')),
    readJson(join(HARNESS_ROOT, 'package.json')),
  ]);
  const version = isRecord(plugin) ? plugin.version : undefined;
  const repository = isRecord(manifest) ? manifest.repository : undefined;
  const packageManager = isRecord(manifest)
    ? manifest.packageManager
    : undefined;
  const devDependencies = isRecord(manifest)
    ? manifest.devDependencies
    : undefined;
  const peerDependencies = isRecord(manifest)
    ? manifest.peerDependencies
    : undefined;
  const playwright = isRecord(peerDependencies)
    ? peerDependencies['playwright-core']
    : undefined;
  const publishConfig = isRecord(manifest) ? manifest.publishConfig : undefined;
  const registry = isRecord(publishConfig) ? publishConfig.registry : undefined;
  const typesBun = isRecord(devDependencies)
    ? devDependencies['@types/bun']
    : undefined;
  if (
    typeof version !== 'string' ||
    typeof repository !== 'string' ||
    typeof packageManager !== 'string' ||
    typeof typesBun !== 'string' ||
    typeof playwright !== 'string' ||
    typeof registry !== 'string'
  )
    throw new Error('the harness package lacks its version or pins');
  return {
    version,
    repo: repository.replace(/^github:/, ''),
    registry,
    bunVersion: packageManager.replace(/^bun@/, ''),
    typesBunVersion: typesBun,
    playwrightVersion: playwright,
  };
}

/**
 * The commit of the harness tag `v<version>`: from the harness's own git
 * when the installed harness is a checkout, else from GitHub through
 * `git ls-remote` (no prompt, at most `timeoutMs`); undefined when neither
 * resolves it in time.
 */
export async function resolveHarnessTag(
  harness: Pick<HarnessFacts, 'repo' | 'version'>,
  env: Record<string, string | undefined> = process.env,
  timeoutMs = LS_REMOTE_TIMEOUT_MS,
): Promise<string | undefined> {
  const tag = `v${harness.version}`;
  const gitEnv = { ...env, GIT_TERMINAL_PROMPT: '0' };
  const top = await exec(['git', 'rev-parse', '--show-toplevel'], {
    cwd: HARNESS_ROOT,
    env: gitEnv,
  });
  if (
    top.code === 0 &&
    (await realpath(top.stdout.trim())) === (await realpath(HARNESS_ROOT))
  ) {
    const local = await exec(
      ['git', 'rev-parse', '--verify', '--quiet', `${tag}^{commit}`],
      { cwd: HARNESS_ROOT, env: gitEnv },
    );
    if (local.code === 0 && FULL_SHA.test(local.stdout.trim()))
      return local.stdout.trim();
  }
  const remote = await exec(
    [
      'git',
      'ls-remote',
      `https://github.com/${harness.repo}.git`,
      `refs/tags/${tag}`,
      `refs/tags/${tag}^{}`,
    ],
    { cwd: HARNESS_ROOT, env: gitEnv, timeoutMs },
  );
  const lines = remote.stdout.trim().split('\n');
  const peeled = lines.find((line) => line.endsWith('^{}')) ?? lines[0];
  const sha = peeled?.split('\t')[0];
  return sha !== undefined && FULL_SHA.test(sha) ? sha : undefined;
}

async function readJson(path: string): Promise<unknown> {
  const parsed: unknown = JSON.parse(await Bun.file(path).text());
  return parsed;
}

export interface HarnessFacts {
  readonly version: string;
  /** `owner/name` on GitHub. */
  readonly repo: string;
  /** The npm registry the harness package is published to (`publishConfig.registry`). */
  readonly registry: string;
  readonly bunVersion: string;
  readonly typesBunVersion: string;
  /** The `playwright-core` the web acceptance needs, an optional peer. */
  readonly playwrightVersion: string;
}
