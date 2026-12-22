/**
 * Bun loads the `.env` files of the folder it starts in. In a pull request
 * those are the change's own files, so they must not set what the CLI reads:
 * the scanner's path (`GITLEAKS_BIN`), the title and body to judge, the host.
 */
import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './check/shared.ts';
import { testTempDir } from './machine/test-temp.ts';

const HARNESS = join(import.meta.dir, '..');
const SLOW = 30_000;

/** A product with the CLI linked as an install links it, and a `.env` that names another scanner. */
async function product(): Promise<Product> {
  const root = await testTempDir('env-file-');
  const scanner = join(root, 'scanner');
  const ran = join(root, 'ran');
  await writeFile(scanner, `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o755 });
  await writeFile(join(root, '.env'), `GITLEAKS_BIN=${scanner}\n`);
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      scripts: { staged: 'loopfactory check --staged-secrets' },
    }),
  );
  const bin = join(root, 'node_modules', '.bin');
  await mkdir(bin, { recursive: true });
  await symlink(
    join(HARNESS, 'bin', 'loopfactory'),
    join(bin, 'loopfactory'),
  );
  return { root, scanner, scanned: async () => Bun.file(ran).exists() };
}

describe("a repo's .env file", () => {
  test(
    'does not reach an installed CLI, the real environment does',
    async () => {
      const { root, scanner, scanned } = await product();
      const run = async (extra: Record<string, string>): Promise<unknown> =>
        exec([process.execPath, 'run', 'staged'], {
          cwd: root,
          env: { ...process.env, ...extra },
        });
      await run({});
      expect(await scanned()).toBe(false);
      await run({ GITLEAKS_BIN: scanner });
      expect(await scanned()).toBe(true);
    },
    SLOW,
  );

  test("does not reach the harness's own scripts and hook: naming bun skips the shebang", async () => {
    const files = ['package.json', '.githooks/pre-commit'];
    const texts = await Promise.all(
      files.map(async (file) => readFile(join(HARNESS, file), 'utf8')),
    );
    const starts = texts
      .join('\n')
      .split('\n')
      .filter((line) => /\bbun\b.*bin\/loopfactory/.test(line));
    expect(starts).toHaveLength(4);
    for (const line of starts) expect(line).toContain('bun --no-env-file ');
  });
});

interface Product {
  readonly root: string;
  readonly scanner: string;
  readonly scanned: () => Promise<boolean>;
}
