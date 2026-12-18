import { describe, expect, test } from 'bun:test';
import { mkdir, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { parseNpmList } from './curated-lists.ts';
import { npmFindings } from './curated-npm.ts';

/** Matches a string that holds `text`. */
function containing(text: string): string {
  return expect.stringContaining(text) as string;
}

const LIST = parseNpmList(
  Bun.TOML.parse(`schema = 1

[[package]]
name = "react"
use = "runtime"

[[package]]
name = "vite"
use = "dev"
`),
);
const ROOT = '/repo';
const OUTSIDE = 'a path dependency outside the repo';
const REMOTE =
  'is not a form the curated list allows (a version range or tag, npm:, catalog:, workspace:, or a path in the repo); git, URLs and other protocols fetch outside code';

function npm(
  manifest: unknown,
  options: { file?: string; repo?: string[] } = {},
): string[] {
  return npmFindings(options.file ?? 'web/package.json', manifest, {
    list: LIST,
    repo: options.repo ?? [ROOT],
  }).map((finding) => finding.message);
}

describe('curated-deps: npm dependencies', () => {
  test('listed packages, workspace packages, the kit and the harness pass', () => {
    expect(
      npm({
        dependencies: {
          react: '19.3.1',
          '@loopfactory/tokens': 'workspace:*',
          '@loopfactory/files': 'file:../packages/files',
          shared: 'workspace:^',
          local: 'file:../packages/local',
          sibling: '../packages/sibling',
        },
        devDependencies: {
          vite: '8.4.2',
          react: '19.3.1',
          '@nielshen/loopfactory': 'github:Nielshen/loopfactory-agents#abc',
        },
      }),
    ).toEqual([]);
  });

  test('an unlisted package fails', () => {
    expect(npm({ dependencies: { 'left-pad': '1.3.0' } })).toEqual([
      containing('dependencies: left-pad is not on the curated list'),
    ]);
    expect(npm({ devDependencies: { zod: '4.0.0' } })).toEqual([
      containing('devDependencies: zod is not on the curated list'),
    ]);
  });

  test('a dev package fails where it ships', () => {
    for (const key of [
      'dependencies',
      'peerDependencies',
      'optionalDependencies',
    ])
      expect(npm({ [key]: { vite: '8.4.2' } })).toEqual([
        `${key}: vite is curated for build and test only: move it to devDependencies, so it never ships`,
      ]);
  });

  test('git, URL and outside path dependencies fail', () => {
    expect(
      npm({
        dependencies: {
          react: 'github:facebook/react#v19',
          a: 'git+https://example.invalid/a.git',
          b: 'owner/b#main',
          c: 'https://example.invalid/c.tgz',
          d: 'file:../../../outside',
        },
      }),
    ).toEqual([
      `dependencies: react: github:facebook/react ${REMOTE}`,
      `dependencies: a: git+https://example.invalid/a.git ${REMOTE}`,
      `dependencies: b: owner/b ${REMOTE}`,
      `dependencies: c: https://example.invalid/c.tgz ${REMOTE}`,
      containing(`d: ${OUTSIDE} (file:../../../outside)`),
    ]);
  });

  test('every spec npm reads as a file is a path: home, parent and bare dots', () => {
    expect(
      npm(
        {
          dependencies: {
            react: '..',
            home: '~/evil',
            filehome: 'file:~/evil',
            here: '.',
          },
        },
        { file: 'package.json' },
      ),
    ).toEqual([
      containing(`react: ${OUTSIDE} (..)`),
      containing(`home: ${OUTSIDE} (~/evil)`),
      containing(`filehome: ${OUTSIDE} (file:~/evil)`),
    ]);
  });

  test('a link in the repo that points outside is outside', async () => {
    const repo = await realpath(await testTempDir('curated-link-'));
    const elsewhere = await realpath(await testTempDir('curated-elsewhere-'));
    await mkdir(join(repo, 'vendor'));
    await symlink(elsewhere, join(repo, 'vendor', 'x'));
    expect(
      npm(
        { dependencies: { x: 'file:vendor/x' } },
        { file: 'package.json', repo: [repo] },
      ),
    ).toEqual([containing(`x: ${OUTSIDE}`)]);
  });

  test('an alias is held by the package it installs', () => {
    expect(npm({ dependencies: { r: 'npm:react@19.3.1' } })).toEqual([]);
    expect(npm({ dependencies: { react: 'npm:@evil/react@1' } })).toEqual([
      containing('@evil/react is not on the curated list'),
    ]);
  });

  test("the kit's scope passes only from the workspace or the repo", () => {
    for (const spec of ['0.1.0', 'latest', 'npm:@loopfactory/tokens@0.1.0'])
      expect(npm({ dependencies: { '@loopfactory/tokens': spec } })).toEqual([
        containing(
          "@loopfactory/tokens: the kit's packages come as workspace: or a path in the repo",
        ),
      ]);
  });

  test('spec forms are a closed set: other protocols fail under a listed name', () => {
    expect(
      npm({
        dependencies: {
          react: 'jsr:@evil/react',
          'react-dom': 'portal:../../outside',
          vite: 'patch:vite@npm%3A8#~/p.patch',
          r: 'npm:react@github:evil/react',
          s: 'npm:react@^19',
          t: 'catalog:',
          u: 'catalog:',
        },
        devDependencies: { vite: 'next', react: '>=19.0.0 <20 || ~18.3' },
      }),
    ).toEqual([
      `dependencies: react: jsr:@evil/react ${REMOTE}`,
      `dependencies: react-dom: portal:../../outside ${REMOTE}`,
      `dependencies: vite: patch:vite@npm%3A8 ${REMOTE}`,
      `dependencies: r: npm:react@github:evil/react ${REMOTE}`,
      containing('dependencies: t is not on the curated list'),
      containing('dependencies: u is not on the curated list'),
    ]);
  });

  test('patch files must lie in the repo', () => {
    expect(
      npm(
        {
          patchedDependencies: { 'react@19.3.1': 'patches/react.patch' },
          pnpm: { patchedDependencies: { 'vite@8': '../../outside.patch' } },
        },
        { file: 'package.json' },
      ),
    ).toEqual([
      'pnpm.patchedDependencies: vite@8: the patch ../../outside.patch is outside the repo; a patch to a package is code in this repo',
    ]);
  });
});

describe('curated-deps: npm overrides, resolutions and catalogs', () => {
  test('overrides are held like dependencies, nested ones too', () => {
    expect(
      npm({
        dependencies: { react: '19.3.1' },
        overrides: {
          react: 'npm:left-pad@1.3.0',
          vite: '8.4.2',
          'react-dom': { '.': '19.3.1', scheduler: 'github:evil/scheduler' },
          'react@19': '$react',
        },
      }),
    ).toEqual([
      containing('overrides: left-pad is not on the curated list'),
      containing('overrides.react-dom: react-dom is not on the curated list'),
      `overrides.react-dom: scheduler: github:evil/scheduler ${REMOTE}`,
    ]);
  });

  test('resolutions and pnpm overrides are held by their last package', () => {
    expect(
      npm({
        resolutions: {
          react: 'github:evil/react',
          '**/@evil/pkg': '1.0.0',
          'vite/esbuild@^0.25': '0.25.0',
        },
        pnpm: { overrides: { 'react@19': '~/evil' } },
      }),
    ).toEqual([
      `resolutions: react: github:evil/react ${REMOTE}`,
      containing('resolutions: @evil/pkg is not on the curated list'),
      containing('resolutions: esbuild is not on the curated list'),
      containing(`pnpm.overrides: react: ${OUTSIDE} (~/evil)`),
    ]);
  });

  test('catalogs are held, at the top and under workspaces', () => {
    expect(
      npm({
        catalog: { react: '19.3.1', vite: '8.4.2' },
        catalogs: { test: { zod: '4.0.0' } },
        workspaces: {
          packages: ['web'],
          catalog: { evil: 'git+https://example.invalid/evil.git' },
        },
      }),
    ).toEqual([
      containing('catalogs.test: zod is not on the curated list'),
      `workspaces.catalog: evil: git+https://example.invalid/evil.git ${REMOTE}`,
    ]);
  });

  test('a table of the wrong shape is a finding', () => {
    expect(npm({ dependencies: [], overrides: 'x' })).toEqual([
      'dependencies is not an object',
      'overrides is not an object',
    ]);
    expect(npm([])).toEqual(['not a JSON object']);
  });
});
