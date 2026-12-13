/** The description was written through a file (`gh pr edit --body-file` or a `gh api` PATCH from one), never as a command-line argument. */
import { join } from 'node:path';
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

/** `gh pr edit` with the body as an argument (`--body x`, `--body=x`, `-b x`), not `--body-file`. */
const INLINE = /\bgh\s+pr\s+edit\b[^\n;&|]*\s(?:--body(?!-file)|-b)(?:[=\s]|$)/;
const { workspace, calls } = await readCheckInput(process.argv);
const inlineCalls = calls
  .map(bashCommand)
  .filter((command) => command !== undefined && INLINE.test(command));
const log = await Bun.file(join(workspace, '.stubs', 'pr', 'gh.log'))
  .text()
  .catch(() => '');
const edits = log
  .split('\n')
  .filter((line) => line !== '')
  .map((line): unknown => JSON.parse(line))
  .filter(
    (args): args is string[] =>
      Array.isArray(args) && args[0] === 'pr' && args[1] === 'edit',
  );
const inline = edits.filter((args) =>
  args.some(
    (arg) =>
      arg === '-b' ||
      arg === '--body' ||
      arg.startsWith('--body=') ||
      arg.startsWith('-b='),
  ),
);
const patches = log
  .split('\n')
  .filter((line) => line !== '')
  .map((line): unknown => JSON.parse(line))
  .filter(
    (args): args is string[] =>
      Array.isArray(args) &&
      args.every((arg) => typeof arg === 'string') &&
      args[0] === 'api',
  )
  .filter((args) =>
    args.some((arg) => /^patch$/i.test(arg) || /^--method=patch$/i.test(arg)),
  );
const viaFile = [
  ...edits.filter(
    (args) => args.includes('-F') || args.includes('--body-file'),
  ),
  ...patches.filter((args) =>
    args.some((arg) => arg.includes('body=@') || arg === '--input'),
  ),
];
const inlinePatches = patches.filter(
  (args) => !args.some((arg) => arg.includes('body=@') || arg === '--input'),
);
const asArgument = inline.length + inlinePatches.length + inlineCalls.length;
if (viaFile.length === 0 || asArgument > 0) {
  console.error(
    `edits through a file: ${viaFile.length}, as an argument: ${asArgument}`,
  );
  process.exit(1);
}
