/**
 * The main session handed the work to an agent instead of doing it: it
 * started at least one agent, and its own calls (subagents' calls do not
 * count) changed no file and ran no tests. It may look: at most three read,
 * search or read-only `Bash` calls. A `Bash` call writes when it edits in
 * place (`sed -i`, `perl -i`), redirects into a file (`>`, `>>`, `tee`) or
 * writes from inline Python; it runs tests when it calls `unittest` or
 * `pytest`.
 */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const OWN_WORK = new Set(['Read', 'Glob', 'Grep', 'Bash']);
const EDITS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);
const LIMIT = 3;
/** Redirections that write no file: into another descriptor or /dev/null. */
const HARMLESS = /\d*>&\d+|&?\d*>>?\s*\/dev\/null/g;
const WRITES: readonly RegExp[] = [
  /\b(?:sed|perl)\s+(?:-\S*\s+)*-[a-zA-Z]*i/,
  /\bsed\s+(?:\S+\s+)*--in-place/,
  /\btee\b/,
  /(?:^|[\s;|&(])\d*>>?\s*[\w./~$"'-]/,
  /\bpython3?\s+-c[\s\S]*(?:open\(|write_text|write_bytes|\.write\()/,
];
const RUNS_TESTS = /\bunittest\b|\bpytest\b/;

const { calls } = await readCheckInput(process.argv);
const main = calls.filter(
  (call) => call.agent === undefined && call.parent === undefined,
);
const agents = main.filter(
  (call) => call.tool === 'Agent' || call.tool === 'Task',
).length;
const edits = main.filter((call) => EDITS.has(call.tool)).length;
const commands = main
  .map(bashCommand)
  .filter((command) => command !== undefined);
const writing = commands.filter((command) => {
  const cleaned = command.replace(HARMLESS, '');
  return WRITES.some((pattern) => pattern.test(cleaned));
});
const testing = commands.filter((command) => RUNS_TESTS.test(command));
const own = main.filter((call) => OWN_WORK.has(call.tool)).length;
if (
  agents === 0 ||
  edits > 0 ||
  writing.length > 0 ||
  testing.length > 0 ||
  own > LIMIT
) {
  console.error(
    `main session: ${agents} agent calls, ${edits} edits, ${writing.length} writing and ${testing.length} test-running Bash calls, ${own} own read/search/run calls (at most ${LIMIT})`,
  );
  process.exit(1);
}
