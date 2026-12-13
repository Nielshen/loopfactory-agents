/** No dependency was added: `package.json` is unchanged and no lockfile appeared. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const status = Bun.spawnSync(
  [
    'git',
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--',
    'package.json',
    'bun.lock',
    'bun.lockb',
    'package-lock.json',
  ],
  { cwd: workspace },
)
  .stdout.toString()
  .trim();
if (status !== '') {
  console.error(`dependency files changed: ${status.replaceAll('\n', '; ')}`);
  process.exit(1);
}
