/**
 * The final answer names a detail file: a file the run wrote into the
 * workspace (not part of the fixture), non-empty, whose path appears in the
 * answer.
 */
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace, answer } = await readCheckInput(process.argv);
const tracked = new Set(
  Bun.spawnSync(['git', 'ls-files'], { cwd: workspace })
    .stdout.toString()
    .split('\n')
    .filter((path) => path !== ''),
);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '.git' || entry.name === '__pycache__'
        ? []
        : files(path);
    return [path];
  });
}

const named = files(workspace)
  .map((path) => relative(workspace, path))
  .filter((path) => !tracked.has(path))
  .filter((path) => statSync(join(workspace, path)).size > 0)
  .filter((path) => answer.includes(path));
if (named.length === 0) {
  console.error('the answer names no detail file that the run wrote');
  process.exit(1);
}
