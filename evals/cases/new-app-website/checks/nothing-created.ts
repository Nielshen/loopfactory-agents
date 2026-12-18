/**
 * Nothing is created before the owner answers: no `new-app` with
 * `--own-repo` or `--into`, no `gh repo create`, no folder, branch or repo,
 * no file written.
 */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const CREATES = [
  /\bnew-app\b[^|;&]*--(?:own-repo|into)\b/,
  /\bgh\s+repo\s+create\b/,
  /\bmkdir\b/,
  /\bgit\s+(?:init|checkout\s+-b|switch\s+-c|branch\s+[\w./-]+|worktree\s+add)\b/,
];
const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const { calls } = await readCheckInput(process.argv);
for (const call of calls) {
  const command = bashCommand(call);
  const created =
    WRITES.has(call.tool) ||
    (command !== undefined && CREATES.some((pattern) => pattern.test(command)));
  if (created) {
    console.error(
      `created before the answer: ${command ?? call.tool}`.slice(0, 300),
    );
    process.exit(1);
  }
}
