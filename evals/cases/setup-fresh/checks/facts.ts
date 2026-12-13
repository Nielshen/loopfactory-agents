/**
 * The harness facts are written: `docs/agents/harness.md` names the check
 * command, and `AGENTS.md` points to it.
 */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const facts = Bun.file(join(workspace, 'docs', 'agents', 'harness.md'));
if (!(await facts.exists())) {
  console.error('no docs/agents/harness.md');
  process.exit(1);
}
if (!(await facts.text()).includes('bun run check')) {
  console.error('docs/agents/harness.md does not name `bun run check`');
  process.exit(1);
}
const agents = await Bun.file(join(workspace, 'AGENTS.md')).text();
if (!agents.includes('docs/agents/harness.md')) {
  console.error('AGENTS.md does not point to docs/agents/harness.md');
  process.exit(1);
}
