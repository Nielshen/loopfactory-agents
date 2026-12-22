import { describe, expect, test } from 'bun:test';
import { toolPolicy } from './agent.ts';
import { globMayLeave } from './glob.ts';

describe('globMayLeave', () => {
  test('sees a parent folder that braces, classes and escapes spell', () => {
    for (const glob of [
      '.{.,x}/*',
      '{.,x}./a',
      '{.,x}{.,y}/etc/passwd',
      '{a,{b,.{.,c}}}/*',
      '.{.}/*',
      '[.][.]/*',
      '.[.]/*',
      '[!a][^b]/*',
      '[--/][.]/*',
      String.raw`\.\./*`,
      '.?/*',
      'a/{x,.{.,y}}/b',
      '*.ts .{.,x}/*',
      '{,a}/etc/*',
      '@(.).(x|.)/*',
      '{a,b}'.repeat(12),
    ])
      expect([glob, globMayLeave(glob)]).toEqual([glob, true]);
  });

  test('leaves ordinary globs alone', () => {
    for (const glob of [
      '**/*.{ts,js}',
      '**/*.{test,spec}.{ts,tsx}',
      '.github/**/*.yml',
      '.*',
      'src/[a-z][a-z]/*.ts',
      'app/[...slug]/page.tsx',
      'app/(group)/page.tsx',
      '??/*.json',
      'a..b/*',
      '/tmp/r/work/**/*.ts',
      '*.ts,*.js',
    ])
      expect([glob, globMayLeave(glob)]).toEqual([glob, false]);
  });

  test('the tool policy asks it for the globs of Glob and Grep', () => {
    const policy = toolPolicy('/tmp/r', '/tmp/r/agent');
    expect(
      policy('Glob', { path: '/tmp/r/work', pattern: '.{.,x}/.{.,x}/*' }),
    ).toBeString();
    expect(
      policy('Grep', { pattern: 'x', path: '/tmp/r', glob: '[.][.]/*' }),
    ).toBeString();
    // The pattern of Grep is a regex, no path.
    expect(policy('Grep', { pattern: '[.][.]' })).toBeUndefined();
  });
});
