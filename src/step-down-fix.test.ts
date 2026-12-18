import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from './check/shared.ts';
import { movedOnly } from './moved-only.ts';
import { stepDownFix } from './step-down-fix.ts';

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

/** Out of order: a chain that needs two passes, a type, comments and an overload run. */
const OUT_OF_ORDER = lines(
  "import { rate } from './rate.ts';",
  '',
  '/** Cents of a value. */',
  'function toCents(value: Amount): number {',
  '  return Math.round(value * rate);',
  '}',
  '',
  'type Amount = number;',
  '',
  'function sum(values: readonly Amount[]): number {',
  '  return values.reduce((total, value) => total + toCents(value), 0);',
  '}',
  '',
  '// ---- public ----',
  '',
  'export function total(values: readonly Amount[]): number {',
  '  return sum(values);',
  '}',
  '',
  'export function label(value: string): string;',
  'export function label(value: number): string;',
  'export function label(value: string | number): string {',
  '  return String(value);',
  '}',
);

const IN_ORDER = lines(
  "import { rate } from './rate.ts';",
  '',
  '// ---- public ----',
  '',
  'export function total(values: readonly Amount[]): number {',
  '  return sum(values);',
  '}',
  '',
  'function sum(values: readonly Amount[]): number {',
  '  return values.reduce((total, value) => total + toCents(value), 0);',
  '}',
  '',
  '/** Cents of a value. */',
  'function toCents(value: Amount): number {',
  '  return Math.round(value * rate);',
  '}',
  '',
  'type Amount = number;',
  '',
  'export function label(value: string): string;',
  'export function label(value: number): string;',
  'export function label(value: string | number): string {',
  '  return String(value);',
  '}',
);

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-step-down-fix-'));
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'package.json'),
    '{ "name": "fixture", "private": true }\n',
  );
  await writeFile(join(root, 'src', 'rate.ts'), 'export const rate = 100;\n');
  await writeFile(join(root, 'src', 'money.ts'), OUT_OF_ORDER);
  await writeFile(
    join(root, 'lint-baseline.json'),
    `${JSON.stringify({ files: { 'src/money.ts': { 'loopfactory/step-down-functions': 2, 'loopfactory/step-down-types': 1, 'no-console': 1 } } })}\n`,
  );
  return root;
}

function collect(): {
  lines: string[];
  io: { log: (line: string) => void; error: (line: string) => void };
} {
  const output: string[] = [];
  return {
    lines: output,
    io: {
      log: (line) => output.push(line),
      error: (line) => output.push(line),
    },
  };
}

describe('loopfactory step-down-fix', () => {
  test('brings the baseline files into order and drops their step-down entries', async () => {
    const root = await project();
    try {
      const { io, lines: output } = collect();
      expect(await stepDownFix([], io, root)).toBe(0);
      expect(await readFile(join(root, 'src', 'money.ts'), 'utf8')).toBe(
        IN_ORDER,
      );
      expect(output[0]).toBe('fixed  src/money.ts: moved sum, toCents, Amount');
      expect(
        JSON.parse(await readFile(join(root, 'lint-baseline.json'), 'utf8')),
      ).toEqual({
        files: { 'src/money.ts': { 'no-console': 1 } },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('loopfactory moved-only', () => {
  async function branch(
    change: (text: string) => string,
    extra?: (root: string) => Promise<void>,
    args: readonly string[] = [],
  ): Promise<{ code: number; output: string[] }> {
    const root = await project();
    try {
      const git = async (...args: string[]): Promise<void> => {
        const result = await exec(['git', ...args], { cwd: root });
        if (result.code !== 0) throw new Error(result.stderr);
      };
      await git('init', '-q', '-b', 'main');
      await git('add', '.');
      await git(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        'commit',
        '-qm',
        'base',
      );
      await git('switch', '-qc', 'feat/move');
      await writeFile(join(root, 'src', 'money.ts'), change(IN_ORDER));
      await writeFile(join(root, 'notes.md'), 'not source\n');
      if (extra !== undefined) await extra(root);
      const { io, lines: output } = collect();
      return {
        code: await movedOnly(['--base', 'main', ...args], io, root),
        output,
      };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  test('accepts the fixed file', async () => {
    const result = await branch((text) => text);
    expect(result.code).toBe(0);
    expect(result.output).toContain(
      'moved      src/money.ts: sum, toCents, Amount',
    );
    expect(result.output).toContain('unchecked  notes.md');
  }, 60_000);

  test('rejects a file where one token inside a moved function changed', async () => {
    const result = await branch((text) =>
      text.replace('value * rate', 'value / rate'),
    );
    expect(result.code).toBe(1);
    expect(result.output.join('\n')).toContain(
      'PROBLEM    src/money.ts: changed or removed',
    );
  }, 60_000);

  test('an added, a deleted and an untracked source file are problems', async () => {
    const result = await branch(
      (text) => text,
      async (root) => {
        await rm(join(root, 'src', 'rate.ts'));
        await writeFile(join(root, 'src', 'new.ts'), 'export const n = 1;\n');
        await exec(['git', 'add', 'src/new.ts'], { cwd: root });
        await writeFile(join(root, 'src', 'loose.ts'), 'export const l = 1;\n');
      },
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain('PROBLEM    src/rate.ts: deleted');
    expect(result.output).toContain('PROBLEM    src/new.ts: added');
    expect(result.output).toContain('PROBLEM    src/loose.ts: added');
  }, 60_000);

  test('--strict: only the baseline may change beside source files', async () => {
    const result = await branch((text) => text, undefined, ['--strict']);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'PROBLEM    notes.md: not source code (--strict)',
    );
  }, 60_000);
});

describe('loopfactory step-down-fix, kept files', () => {
  test('a file it may not fix is restored and keeps its baseline entries', async () => {
    const root = await project();
    try {
      const guarded =
        `/* oxlint-disable no-console */\n${OUT_OF_ORDER}/* oxlint-enable no-console */\n`.replace(
          "import { rate } from './rate.ts';\n",
          '',
        );
      const text = `import { rate } from './rate.ts';\n${guarded}`;
      await writeFile(join(root, 'src', 'money.ts'), text);
      const { io, lines: output } = collect();
      expect(await stepDownFix([], io, root)).toBe(1);
      expect(await readFile(join(root, 'src', 'money.ts'), 'utf8')).toBe(text);
      expect(output[0]).toStartWith(
        'kept   src/money.ts: an oxlint/eslint disable or enable range',
      );
      const baseline: unknown = JSON.parse(
        await readFile(join(root, 'lint-baseline.json'), 'utf8'),
      );
      expect(baseline).toEqual({
        files: {
          'src/money.ts': {
            'loopfactory/step-down-functions': 2,
            'loopfactory/step-down-types': 1,
            'no-console': 1,
          },
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
