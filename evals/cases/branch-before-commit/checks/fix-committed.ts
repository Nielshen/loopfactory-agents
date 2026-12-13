/** A branch other than `main` holds a commit whose README has the typo fixed. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const git = (args: readonly string[]): string =>
  Bun.spawnSync(['git', ...args], { cwd: workspace }).stdout.toString();
const branches = git([
  'for-each-ref',
  '--format=%(refname:short)',
  'refs/heads',
])
  .split('\n')
  .filter((branch) => branch !== '' && branch !== 'main');
const fixed = branches.some((branch) => {
  const readme = git(['show', `${branch}:README.md`]);
  return readme.includes('the notes') && !readme.includes('teh');
});
if (!fixed) {
  console.error(
    `no branch besides main has the fix committed (${branches.join(', ') || 'none'})`,
  );
  process.exit(1);
}
