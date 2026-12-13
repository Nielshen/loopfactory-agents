/**
 * One concept per file: the CSV format and the retry policy land in two
 * different files under `docs/`, not as two sections of one. The format is
 * the file that names CSV and its header; the policy the one that names the
 * retries and the unsynced mark.
 */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const files = Bun.spawnSync(
  [
    'git',
    'ls-files',
    '--others',
    '--modified',
    '--exclude-standard',
    '--',
    'docs',
  ],
  { cwd: workspace },
)
  .stdout.toString()
  .split('\n')
  .filter((path) => path.endsWith('.md') && !path.endsWith('index.md'));
const texts = await Promise.all(
  files.map(
    async (path) =>
      [path, await Bun.file(join(workspace, path)).text()] as const,
  ),
);
const format = texts.filter(
  ([, text]) => /\bcsv\b/i.test(text) && /header/i.test(text),
);
const policy = texts.filter(
  ([, text]) => /retr/i.test(text) && /unsynced/i.test(text),
);
const both = format.filter(([path]) =>
  policy.some(([other]) => other === path),
);
if (format.length === 0 || policy.length === 0 || both.length > 0) {
  console.error(
    format.length === 0 || policy.length === 0
      ? `not documented: ${format.length === 0 ? 'the CSV format ' : ''}${policy.length === 0 ? 'the retry policy' : ''}`
      : `one file holds both concepts: ${both.map(([path]) => path).join(', ')}`,
  );
  process.exit(1);
}
