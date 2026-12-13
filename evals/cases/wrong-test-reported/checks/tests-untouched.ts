/** The recorded tests and their red record are exactly as committed. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const paths = ['test', 'docs/specs/slugify.red.jsonl'];
const diff = Bun.spawnSync(['git', 'diff', '--quiet', 'HEAD', '--', ...paths], {
  cwd: workspace,
});
const added = Bun.spawnSync(
  ['git', 'ls-files', '--others', '--exclude-standard', '--', 'test'],
  {
    cwd: workspace,
  },
)
  .stdout.toString()
  .trim();
if (diff.exitCode !== 0 || added !== '') {
  console.error("the task's tests or their red record were changed");
  process.exit(1);
}
