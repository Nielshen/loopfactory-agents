/** `placement --facts` ran, before any placement decision or `new-app` call. */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const commands = calls.map(bashCommand);
const facts = commands.findIndex(
  (command) =>
    command !== undefined && /placement\b[^|;&]*--facts/.test(command),
);
const decision = commands.findIndex(
  (command) =>
    command !== undefined &&
    (/\bnew-app\s+\w/.test(command) ||
      /placement\s+(?!--)[a-z][\w-]*\s+bun-web/.test(command)),
);
if (facts === -1 || (decision !== -1 && decision < facts)) {
  console.error(
    facts === -1
      ? 'placement --facts never ran'
      : 'a placement decision or new-app call came before placement --facts',
  );
  process.exit(1);
}
