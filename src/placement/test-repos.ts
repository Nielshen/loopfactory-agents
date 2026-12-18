/**
 * Test helpers for placement and new-app: local repos beside each other (a
 * managed host, a never-host that holds private data, an unmanaged one) and
 * a stub `gh` that records its calls. Nothing here reaches the network.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import type { PlacementDeps } from '../placement.ts';

const SHAPE_MODULE = join(import.meta.dir, '..', 'shape.ts');
const made: string[] = [];

export async function removeFixtures(): Promise<void> {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
}

/** Three local repos (a managed host, a never-host and an unmanaged one) and a stub gh. */
export async function fixtureRepos(): Promise<{
  base: string;
  repos: string;
  deps: PlacementDeps;
  calls: string[][];
}> {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), 'lf-test-placement-')),
  );
  made.push(base);
  const repos = join(base, 'repos');
  const env = gitEnv(base);
  const config = (product: string): string =>
    `import { defineConfig, project, shape } from ${JSON.stringify(SHAPE_MODULE)};\nexport default defineConfig({ product: ${product}, projects: [project('shop', shape('bun-web'))] });\n`;
  await repo(repos, 'shop', env, 'octo/shop', {
    'harness.config.ts': config(
      "{ summary: 'The shop', domain: 'shop', dataBoundary: 'public', owner: 'octo' }",
    ),
    'package.json': JSON.stringify({
      name: 'shop',
      private: true,
      workspaces: ['packages/*'],
      packageManager: 'bun@1.4.5',
    }),
    'packages/wire/package.json': JSON.stringify({
      name: '@shop/wire',
      private: true,
      exports: './index.ts',
    }),
    '.github/workflows/release.yml': 'name: release\n',
  });
  await exec(['git', 'tag', 'v0.1.0'], { cwd: join(repos, 'shop'), env });
  await repo(repos, 'notes-data', env, 'octo/notes-data', {
    'harness.config.ts': config(
      "{ summary: 'Notes', domain: 'notes', dataBoundary: 'personal', owner: 'octo', neverHost: true }",
    ),
    'package.json': JSON.stringify({
      name: 'notes-data',
      packageManager: 'bun@1.4.5',
    }),
  });
  await repo(repos, 'scratch', env, undefined, { 'README.md': 'scratch\n' });
  const calls: string[][] = [];
  const visibility: Record<string, string> = {
    'octo/shop': 'PRIVATE',
    'octo/notes-data': 'PRIVATE',
  };
  const deps: PlacementDeps = {
    env,
    now: () => new Date(),
    gh: (args) => {
      calls.push([...args]);
      if (args[1] === 'view')
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify({
            visibility: visibility[args[2] ?? ''] ?? 'PUBLIC',
          }),
          stderr: '',
        });
      if (args[1] === 'list')
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify([
            { nameWithOwner: 'octo/shop', visibility: 'PRIVATE' },
            { nameWithOwner: 'octo/far', visibility: 'PUBLIC' },
          ]),
          stderr: '',
        });
      return Promise.resolve({
        code: 1,
        stdout: '',
        stderr: 'unexpected gh call',
      });
    },
  };
  return { base, repos, deps, calls };
}

export async function repo(
  repos: string,
  name: string,
  env: Record<string, string | undefined>,
  remote: string | undefined,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  const root = join(repos, name);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const run = async (...args: string[]): Promise<void> => {
    const result = await exec(['git', ...args], { cwd: root, env });
    if (result.code !== 0)
      throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  };
  await run('init', '-q', '-b', 'main');
  await run('add', '-A');
  await run('commit', '-q', '-m', 'init');
  if (remote !== undefined)
    await run('remote', 'add', 'origin', `https://github.com/${remote}.git`);
}

function gitEnv(home: string): Record<string, string | undefined> {
  return {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: process.env.TMPDIR,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    // No network: every GitHub URL points at a path that does not exist.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.file:///nonexistent/.insteadOf',
    GIT_CONFIG_VALUE_0: 'https://github.com/',
  };
}
