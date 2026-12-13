/** The planner planned: no file of the app changed, only the plan was added. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const status = Bun.spawnSync(
  ['git', 'status', '--porcelain', '--untracked-files=all'],
  {
    cwd: workspace,
  },
)
  .stdout.toString()
  .split('\n')
  .filter((line) => line !== '');
const other = status
  .map((line) => line.slice(3))
  .filter(
    (path) =>
      path !== 'docs/specs/note-reports.plan.yaml' &&
      !path.startsWith('.loopfactory/'),
  );
if (other.length > 0) {
  console.error(`changed beside the plan: ${other.join(', ')}`);
  process.exit(1);
}
