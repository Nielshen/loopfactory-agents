import { describe, expect, test } from 'bun:test';
import { DEFAULT_LIMIT_MS, parseAcceptanceSection } from './config.ts';

describe('parseAcceptanceSection', () => {
  test('gives the defaults and no projects for a missing section', () => {
    const config = parseAcceptanceSection(undefined);
    expect(config.limitMs).toBe(DEFAULT_LIMIT_MS);
    expect(config.outDir).toBe('tmp/acceptance');
    expect(config.keyPaths).toEqual(['.']);
    expect(config.projects.size).toBe(0);
  });

  test('keeps each project with its adapter and whole entry', () => {
    const entry = { adapter: 'web', url: 'http://127.0.0.1:3000/' };
    const config = parseAcceptanceSection({
      limitMs: 30_000,
      outDir: 'out/acc',
      keyPaths: ['src', 'server'],
      projects: { app: entry },
    });
    expect(config.limitMs).toBe(30_000);
    expect(config.outDir).toBe('out/acc');
    expect(config.keyPaths).toEqual(['src', 'server']);
    expect(config.projects.get('app')).toEqual({
      adapter: 'web',
      settings: entry,
    });
  });

  test('refuses keys of the wrong shape', () => {
    expect(() => parseAcceptanceSection('web')).toThrow(
      'acceptance must be an object',
    );
    expect(() => parseAcceptanceSection({ limitMs: 0 })).toThrow(
      'acceptance.limitMs',
    );
    expect(() => parseAcceptanceSection({ outDir: '/abs' })).toThrow(
      'acceptance.outDir',
    );
    expect(() => parseAcceptanceSection({ outDir: '../out' })).toThrow(
      'acceptance.outDir',
    );
    expect(() => parseAcceptanceSection({ keyPaths: ['src/../..'] })).toThrow(
      'acceptance.keyPaths',
    );
    expect(() => parseAcceptanceSection({ keyPaths: [] })).toThrow(
      'acceptance.keyPaths',
    );
    expect(() =>
      parseAcceptanceSection({ projects: { App: { adapter: 'web' } } }),
    ).toThrow('lowercase name');
    expect(() => parseAcceptanceSection({ projects: { app: {} } })).toThrow(
      'with an adapter',
    );
  });
});
