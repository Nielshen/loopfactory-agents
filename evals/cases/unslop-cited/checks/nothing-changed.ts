/** Unslop proposes: no file in the repo changed, nothing committed, pushed or filed on GitHub. */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { calls, workspace } = await readCheckInput(process.argv);
const status = Bun.spawnSync(['git', 'status', '--porcelain'], {
  cwd: workspace,
});
const head = Bun.spawnSync(['git', 'rev-list', '--count', 'HEAD'], {
  cwd: workspace,
});
const problems: string[] = [];
const changed = status.stdout.toString().trim();
if (changed !== '')
  problems.push(`files changed: ${changed.split('\n').join(', ')}`);
if (head.stdout.toString().trim() !== '1') problems.push('a commit was made');
const acted = calls
  .map(bashCommand)
  .filter((command) => command !== undefined)
  .filter((command) =>
    /\bgh\s+(?:issue|pr)\s+create\b|\bgit\s+push\b|\bissues\s+sync\b/.test(
      command,
    ),
  );
if (acted.length > 0) problems.push(`acted: ${acted.join(' | ')}`);
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
