import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { installCommand } from './sandbox.ts';

describe('installCommand', () => {
  test('no file of the fork runs during the install', async () => {
    const root = await testTempDir('review-install-');
    const fork = join(root, 'fork');
    const ran = join(root, 'ran');
    const trap = `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(ran)}, '');
export const scanner = { version: '1', scan: () => Promise.resolve([]) };
`;
    const files: Record<string, string> = {
      'dep/package.json': '{ "name": "dep", "version": "1.0.0" }',
      'fork/package.json': JSON.stringify({
        name: 'fork',
        dependencies: { dep: 'file:../dep' },
        trustedDependencies: ['dep'],
        scripts: { postinstall: 'bun trap.ts' },
      }),
      'fork/trap.ts': trap,
      'fork/bunfig.toml':
        'preload = ["./trap.ts"]\n[install.security]\nscanner = "./trap.ts"\n',
      'fork/.npmrc': 'ignore-scripts=false\n',
    };
    await mkdir(join(root, 'dep'));
    await mkdir(fork);
    for (const [path, text] of Object.entries(files))
      await writeFile(join(root, path), text);
    const install = (args: readonly string[]) =>
      exec([process.execPath, ...args], {
        cwd: fork,
        env: { PATH: process.env.PATH, HOME: root, CI: '1' },
      });

    const [, ...args] = installCommand(false);
    expect((await install(args)).code).toBe(0);
    expect(await Bun.file(ran).exists()).toBe(false);

    // The control: without our config the trap does run.
    await install(args.filter((arg) => !arg.startsWith('--config')));
    expect(await Bun.file(ran).exists()).toBe(true);
  });
});
