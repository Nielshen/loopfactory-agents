import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec, toolBin } from '../src/check/shared.ts';
import { testTempDir } from '../src/machine/test-temp.ts';
import { base } from './oxfmt.ts';

/** Formats `source` as `src/main.ts` of a workspace whose source root has `orders/` and `num/`. */
async function format(source: string): Promise<string> {
  const root = await testTempDir('oxfmt-');
  await mkdir(join(root, 'src', 'orders'), { recursive: true });
  await mkdir(join(root, 'src', 'num'));
  const config = join(root, '.oxfmtrc.json');
  await writeFile(
    config,
    JSON.stringify(base({ sourceRoot: join(root, 'src') })),
  );
  const result = await exec(
    [
      process.execPath,
      toolBin('oxfmt', 'oxfmt'),
      '-c',
      config,
      '--stdin-filepath',
      'src/main.ts',
    ],
    { cwd: root, stdin: source },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout;
}

describe('the oxfmt export', () => {
  test('orders import groups as spec 3.3 asks, with no blank line between them', async () => {
    const source = [
      "import { total } from 'orders/total';",
      '',
      "import { parse } from './parse';",
      "import { up } from '../config';",
      "import { load } from 'yaml';",
      "import { readFile } from 'node:fs';",
      "import { clamp } from 'num/clamp';",
      '',
      'console.log(total, parse, up, load, readFile, clamp);',
      '',
    ].join('\n');
    expect(await format(source)).toBe(
      [
        "import { readFile } from 'node:fs';",
        "import { load } from 'yaml';",
        "import { up } from '../config';",
        "import { parse } from './parse';",
        "import { clamp } from 'num/clamp';",
        "import { total } from 'orders/total';",
        '',
        'console.log(total, parse, up, load, readFile, clamp);',
        '',
      ].join('\n'),
    );
  });

  test('uses single quotes, two spaces and a width of 80', async () => {
    const long = `export const words = ["${'a'.repeat(30)}", "${'b'.repeat(30)}", "${'c'.repeat(30)}"];\n`;
    const formatted = await format(long);
    expect(formatted).toContain(`  '${'a'.repeat(30)}',`);
    expect(
      Math.max(...formatted.split('\n').map((line) => line.length)),
    ).toBeLessThanOrEqual(80);
  });

  test('leaves Markdown to the docs linter', () => {
    expect(base().ignorePatterns).toContain('**/*.md');
  });
});
