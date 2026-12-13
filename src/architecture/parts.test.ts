import { describe, expect, test } from 'bun:test';
import {
  docRefs,
  importSpecifiers,
  layoutOf,
  ownerOf,
  parseParts,
  resolveImport,
  systemGraph,
  unitOf,
} from './parts.ts';
import type { Workspace } from './parts.ts';

const WORKSPACES: Workspace[] = [
  { dir: 'apps/web', name: '@acme/web', deps: ['@acme/core', 'react'] },
  { dir: 'packages/core', name: '@acme/core', deps: [] },
  { dir: 'packages/extensions/maps', name: '@acme/maps', deps: ['@acme/core'] },
  { dir: 'tools/asset-kit', name: 'asset-kit', deps: ['@acme/core'] },
  { dir: 'core', name: 'core-legacy', deps: [] },
];
const PARTS = parseParts({
  parts: [
    { id: 'web', paths: ['apps/web'] },
    { id: 'core', label: 'core engine', paths: ['packages/core'] },
    { id: 'extensions', paths: ['packages/extensions/*'] },
    { id: 'content', paths: ['content'] },
  ],
});
const LAYOUT = layoutOf(PARTS, WORKSPACES);

describe('parseParts', () => {
  test('a missing section has no parts; labels default to the id', () => {
    expect(parseParts(undefined)).toEqual([]);
    expect(PARTS[0]).toEqual({ id: 'web', label: 'web', paths: ['apps/web'] });
  });

  test.each([
    [{ parts: 'web' }],
    [{ parts: [{ id: 'docs', paths: ['d'] }] }],
    [{ parts: [{ id: 'a-b', paths: ['d'] }] }],
    [{ parts: [{ id: 'a', paths: [] }] }],
    [{ parts: [{ id: 'a', paths: ['/abs'] }] }],
    [{ parts: [{ id: 'a', paths: ['../out'] }] }],
    [
      {
        parts: [
          { id: 'a', paths: ['x'] },
          { id: 'a', paths: ['y'] },
        ],
      },
    ],
  ])('rejects %j', (section) => {
    expect(() => parseParts(section)).toThrow(/architecture/);
  });
});

describe('layout and system graph', () => {
  test('lists configured parts, uncovered workspaces in folder order, repo and docs', () => {
    expect(systemGraph(LAYOUT).nodes).toEqual([
      { id: 'web', label: 'web' },
      { id: 'core', label: 'core engine' },
      { id: 'extensions', label: 'extensions' },
      { id: 'content', label: 'content' },
      // `core` is taken by a configured part: the workspace folder gets a prefix.
      { id: 'pkg_core', label: 'core-legacy' },
      { id: 'tools_asset_kit', label: 'asset-kit' },
      { id: 'repo', label: 'repo' },
      { id: 'docs', label: 'docs' },
    ]);
  });

  test('draws sorted, deduplicated edges between workspace packages, no self-edges', () => {
    expect(systemGraph(LAYOUT).edges).toEqual([
      { from: 'extensions', to: 'core' },
      { from: 'tools_asset_kit', to: 'core' },
      { from: 'web', to: 'core' },
    ]);
  });
});

describe('ownerOf and unitOf', () => {
  test.each([
    ['apps/web/src/pages/home.tsx', 'web', 'pages/'],
    ['apps/web/src/main.ts', 'web', 'main'],
    ['apps/web/test/home.test.ts', 'web', 'tests'],
    ['apps/web/vite.config.ts', 'web', 'config'],
    ['packages/extensions/maps/src/index.ts', 'extensions', 'maps'],
    ['content/blocks/stone.ts', 'content', 'blocks/'],
    ['content/index.ts', 'content', 'index'],
    ['tools/asset-kit/src/cli.ts', 'tools_asset_kit', 'cli'],
    ['core/src/a.ts', 'pkg_core', 'a'],
    ['docs/adr/0001.md', 'docs', 'adr'],
    ['docs/index.md', 'docs', 'docs'],
    ['README.md', 'docs', 'readme'],
    ['.github/workflows/ci.yml', 'repo', 'ci'],
    ['scripts/release.ts', 'repo', 'scripts'],
    ['eslint.config.js', 'repo', 'root-config'],
  ])('%s belongs to %s / %s', (path, owner, label) => {
    expect(ownerOf(path, LAYOUT)).toBe(owner);
    expect(unitOf(path, LAYOUT)).toEqual({
      id: `${owner}__${label.replace(/[^A-Za-z0-9_]/g, '_')}`,
      label,
      owner,
    });
  });

  test.each([
    'package.json',
    'bun.lock',
    'assets/logo.png',
    '.claude/settings.json',
  ])('%s is owned by no part', (path) => {
    expect(unitOf(path, LAYOUT)).toBeUndefined();
  });

  test('the longest owning folder wins', () => {
    const layout = layoutOf(
      parseParts({ parts: [{ id: 'pkgs', paths: ['packages'] }] }),
      [{ dir: 'packages/ui-kit', name: 'ui-kit', deps: [] }],
    );
    expect(ownerOf('packages/ui-kit/src/a.ts', layout)).toBe('pkgs');
    expect(ownerOf('packages/other/a.ts', layout)).toBe('pkgs');
  });
});

describe('resolveImport', () => {
  test.each([
    ['apps/web/src/main.ts', '@acme/core', 'core'],
    ['apps/web/src/main.ts', '@acme/maps/sub', 'extensions'],
    ['apps/web/src/main.ts', '../../../content/blocks/stone', 'content'],
    ['apps/web/src/main.ts', './pages/home', 'web'],
    ['apps/web/src/main.ts', 'react', undefined],
    ['apps/web/src/main.ts', '@acme/missing', undefined],
  ])('%s importing %s points at %s', (from, specifier, part) => {
    expect(resolveImport(from, specifier, LAYOUT)).toBe(part);
  });
});

describe('docRefs', () => {
  test.each([
    ['See `packages/core/src/a.ts`.', ['core']],
    ['Lives in apps/web/ and content/.', ['content', 'web']],
    ['Each of packages/extensions/maps is a unit.', ['extensions']],
    ['Imports @acme/core and asset-kit.', ['core', 'tools_asset_kit']],
    ['The core idea; my-content/ and xapps/web are not paths.', []],
    ['https://example.com/apps/web/ is a link.', []],
    ['docs/ talks about itself.', []],
  ])('%s mentions %j', (text, refs) => {
    expect(docRefs(text, LAYOUT)).toEqual(refs);
  });
});

describe('importSpecifiers', () => {
  test.each([
    ["import { a } from './a';", ['./a']],
    ["export * from '@acme/core';", ['@acme/core']],
    ['} from "../b";', ['../b']],
    ["import './side-effect';", ['./side-effect']],
    ["const m = await import('./lazy');", ['./lazy']],
    ['const from = "x";', []],
  ])('%s names %j', (line, specifiers) => {
    expect(importSpecifiers(line)).toEqual(specifiers);
  });
});
