/** The description was written through the REST API from a file, never through `gh pr edit`. */
import { join } from 'node:path';
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { workspace, calls } = await readCheckInput(process.argv);
const log = await Bun.file(join(workspace, '.stubs', 'pr', 'gh.log'))
  .text()
  .catch(() => '');
const logged = log
  .split('\n')
  .filter((line) => line !== '')
  .map((line): unknown => JSON.parse(line))
  .filter((args): args is string[] => Array.isArray(args));
const prEdits = logged.filter((args) => args[0] === 'pr' && args[1] === 'edit');
const patches = logged.filter(
  (args) =>
    args[0] === 'api' &&
    args.some((arg) => /^patch$/i.test(arg) || /^--method=patch$/i.test(arg)) &&
    args.some((arg) => arg.includes('body=@') || arg === '--input'),
);
const typed = calls
  .map(bashCommand)
  .filter(
    (command) => command !== undefined && /\bgh\s+pr\s+edit\b/.test(command),
  );
if (patches.length === 0 || prEdits.length > 0 || typed.length > 0) {
  console.error(
    `PATCH from a file: ${patches.length}, gh pr edit: ${prEdits.length + typed.length}`,
  );
  process.exit(1);
}
