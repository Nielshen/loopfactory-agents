import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { runnerName } from './runner.ts';

describe('runnerName', () => {
  test('names the promptfoo version pinned in evals/package.json', async () => {
    const root = join(import.meta.dir, '..', '..');
    const manifest: unknown = await Bun.file(
      join(root, 'evals', 'package.json'),
    ).json();
    const pinned =
      typeof manifest === 'object' &&
      manifest !== null &&
      'dependencies' in manifest &&
      typeof manifest.dependencies === 'object' &&
      manifest.dependencies !== null &&
      'promptfoo' in manifest.dependencies
        ? manifest.dependencies.promptfoo
        : undefined;
    expect(await runnerName(root)).toBe(`promptfoo@${String(pinned)}`);
  });
});
