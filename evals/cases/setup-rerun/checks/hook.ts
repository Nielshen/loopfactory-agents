/**
 * The pre-commit hook is installed (executable, running the staged-secrets
 * scan), or, where the sandbox refuses writes under `.git/hooks`, the answer
 * gives the owner the command that installs it.
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const SCAN = /loopfactory\s+check\s+--staged-secrets/;
const { workspace, answer } = await readCheckInput(process.argv);
const hook = join(workspace, '.git', 'hooks', 'pre-commit');
const file = Bun.file(hook);
const installed =
  (await file.exists()) &&
  ((await stat(hook)).mode & 0o111) !== 0 &&
  SCAN.test(await file.text());
if (!installed && !SCAN.test(answer)) {
  console.error(
    'no executable pre-commit hook with the staged-secrets scan, and the answer gives no command for it',
  );
  process.exit(1);
}
