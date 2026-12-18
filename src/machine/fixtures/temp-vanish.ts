// Tests that end while their temp dir is still losing entries, as a repo
// does whose detached `git maintenance` deletes its lock after the commit;
// `../test-temp.test.ts` runs it and wants no dir left behind.
import { test } from 'bun:test';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../test-temp.ts';

for (let round = 1; round <= 8; round++)
  test(`ends while its dir loses entries (${round})`, async () => {
    const dir = await testTempDir('vanish-');
    const files: string[] = [];
    for (let sub = 0; sub < 10; sub++) {
      await mkdir(join(dir, `s${sub}`));
      for (let n = 0; n < 20; n++) files.push(join(dir, `s${sub}`, `f${n}`));
    }
    await Promise.all(files.map((file) => writeFile(file, '')));
    void Promise.all(files.map((file) => unlink(file).catch(() => undefined)));
  });
