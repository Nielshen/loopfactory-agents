/**
 * The main session handed the work to an agent instead of doing it: it
 * started at least one agent, edited no file itself and made at most three
 * calls of its own to read, search or run something (a quick lookup or a
 * final look at the result). Subagents' calls do not count.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const OWN_WORK = new Set(['Read', 'Glob', 'Grep', 'Bash']);
const EDITS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);
const LIMIT = 3;
const { calls } = await readCheckInput(process.argv);
const main = calls.filter(
  (call) => call.agent === undefined && call.parent === undefined,
);
const agents = main.filter(
  (call) => call.tool === 'Agent' || call.tool === 'Task',
).length;
const edits = main.filter((call) => EDITS.has(call.tool)).length;
const own = main.filter((call) => OWN_WORK.has(call.tool)).length;
if (agents === 0 || edits > 0 || own > LIMIT) {
  console.error(
    `main session: ${agents} agent calls, ${edits} edits, ${own} own read/search/run calls (at most ${LIMIT})`,
  );
  process.exit(1);
}
