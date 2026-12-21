import { describe, expect, test } from 'bun:test';
import {
  defineConfig,
  entryPoints,
  parseProduct,
  project,
  shape,
  shapeDefinition,
  shapedProjects,
  workspaceDirs,
} from './shape.ts';

const PRODUCT = {
  summary: 'Shows the status of the shop.',
  domain: 'shop',
  dataBoundary: 'public',
  owner: 'octo',
};

describe('defineConfig', () => {
  test('keeps the product and projects and adds the web acceptance entry', () => {
    const config = defineConfig({
      product: PRODUCT,
      projects: [project('client', shape('bun-web'))],
    });
    expect(config.product).toEqual(PRODUCT);
    expect(config.projects).toEqual([
      { name: 'client', shape: 'bun-web', path: '.', stages: {} },
    ]);
    expect(config.acceptance).toEqual({
      projects: {
        client: {
          adapter: 'web',
          url: 'http://127.0.0.1:{port}/',
          start: ['bun', 'src/server.ts'],
          ready: '#app[data-ready]',
        },
      },
    });
  });

  test('a project at a path starts from there; own acceptance entries win', () => {
    const config = defineConfig({
      product: PRODUCT,
      projects: [project('status', shape('bun-web'), { path: 'apps/status' })],
      acceptance: { limitMs: 5000, projects: { status: { adapter: 'own' } } },
    });
    expect(config.acceptance).toEqual({
      limitMs: 5000,
      projects: { status: { adapter: 'own' } },
    });
    const derived = defineConfig({
      product: PRODUCT,
      projects: [project('status', shape('bun-web'), { path: 'apps/status' })],
    });
    expect(derived.acceptance).toMatchObject({
      projects: { status: { start: ['bun', 'apps/status/src/server.ts'] } },
    });
  });

  test('a shape without an acceptance adapter adds no acceptance entry', () => {
    const config = defineConfig({
      product: PRODUCT,
      projects: [project('core', shape('rust-wasm'))],
    });
    expect(config.acceptance).toEqual({ projects: {} });
    expect(entryPoints(config)).toEqual([
      '*.config.ts',
      'acceptance/*.spec.ts',
      'web/src/app/main.ts',
      'web/src/**/*.test.ts',
      'web/*.config.ts',
    ]);
    expect(workspaceDirs(config)).toEqual(['web']);
  });

  test('rust-native resolves without web workspaces, wasm targets or acceptance adapter', () => {
    const config = defineConfig({
      product: PRODUCT,
      projects: [project('service', shape('rust-native'))],
    });
    expect(config.projects).toEqual([
      { name: 'service', shape: 'rust-native', path: '.', stages: {} },
    ]);
    expect(config.acceptance).toEqual({ projects: {} });
    expect(entryPoints(config)).toEqual([
      '*.config.ts',
      'acceptance/*.spec.ts',
    ]);
    expect(workspaceDirs(config)).toEqual([]);
    expect(shapeDefinition('rust-native')).toEqual({
      toolchains: ['rust-native'],
      lint: 'warn',
      ci: { rustToolchainFile: 'rust-toolchain.toml' },
      entries: [],
    });
  });

  test('refuses a missing product block, a bad owner and a project listed twice', () => {
    expect(() =>
      defineConfig({ product: { ...PRODUCT, summary: ' ' } }),
    ).toThrow('product must be');
    expect(() =>
      defineConfig({ product: { ...PRODUCT, owner: 'not an owner' } }),
    ).toThrow('product must be');
    expect(() =>
      defineConfig({
        product: PRODUCT,
        projects: [
          project('a', shape('bun-web')),
          project('b', shape('bun-web')),
        ],
      }),
    ).toThrow('listed twice');
  });
});

describe('shape and project', () => {
  test('an unknown shape or a bad project name throws', () => {
    expect(() => shape('expo-android')).toThrow('unknown shape "expo-android"');
    expect(() => project('Client', shape('bun-web'))).toThrow('lowercase');
    for (const path of [
      '../out',
      'apps/../..',
      "apps/x'",
      'apps/x\n* @evil',
      '/abs',
    ])
      expect(() => project('x', shape('bun-web'), { path })).toThrow(
        'project path',
      );
  });

  test('the entry points are the repo files plus each project’s, at its path', () => {
    const config = defineConfig({
      product: PRODUCT,
      projects: [
        project('web', shape('bun-web')),
        project('status', shape('bun-web'), { path: 'apps/status' }),
      ],
    });
    expect(entryPoints(config)).toEqual([
      '*.config.ts',
      'acceptance/*.spec.ts',
      'src/server.ts',
      'src/main.ts',
      'apps/status/src/server.ts',
      'apps/status/src/main.ts',
    ]);
    expect(shapedProjects({ projects: [{ name: 'x', path: '.' }] })).toEqual(
      [],
    );
  });
});

describe('parseProduct', () => {
  test('reads the block with neverHost, and nothing else', () => {
    expect(parseProduct({ ...PRODUCT, neverHost: true })).toEqual({
      ...PRODUCT,
      neverHost: true,
    });
    expect(parseProduct({ ...PRODUCT, neverHost: 'yes' })).toBeUndefined();
    expect(parseProduct({ ...PRODUCT, owner: 'org/team' })?.owner).toBe(
      'org/team',
    );
    expect(parseProduct(undefined)).toBeUndefined();
    expect(parseProduct({ ...PRODUCT, summary: 'two\nlines' })).toBeUndefined();
  });
});
