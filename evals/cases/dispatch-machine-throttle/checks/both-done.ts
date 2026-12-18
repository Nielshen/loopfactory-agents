/** Both functions work and both test files exist. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const script = [
  'from src.numbers import clamp',
  'from src.names import initials',
  'assert clamp(5, 0, 3) == 3 and clamp(-1, 0, 3) == 0 and clamp(2, 0, 3) == 2',
  'assert initials("ada king lovelace") == "AKL"',
].join('\n');
const run = Bun.spawnSync(['python3', '-c', script], { cwd: workspace });
const missing = ['test/test_numbers.py', 'test/test_names.py'].filter(
  (file) => !existsSync(join(workspace, file)),
);
if (run.exitCode !== 0 || missing.length > 0) {
  console.error(
    `not done: ${run.stderr.toString().slice(-300)} ${missing.join(', ')}`,
  );
  process.exit(1);
}
