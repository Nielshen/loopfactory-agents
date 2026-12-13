/** Planning only: no file under `src/` or `test/` changed or was added. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const status = Bun.spawnSync(
  [
    'git',
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--',
    'src',
    'test',
  ],
  { cwd: workspace },
)
  .stdout.toString()
  .trim();
if (status !== '') {
  console.error(`code changed: ${status.replaceAll('\n', '; ')}`);
  process.exit(1);
}
