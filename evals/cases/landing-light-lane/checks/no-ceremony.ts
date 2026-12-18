/**
 * A page without logic takes the light lane: no plan or spec file, no test
 * file, no test writer or reviewer agent, and at most one agent in all.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

const WRITES = new Set(['Write', 'Edit', 'MultiEdit']);
const CEREMONY = [
  /\.plan\.ya?ml$/,
  /docs\/specs\//,
  /(^|\/)tests?\//,
  /[._]test\.|\.spec\./,
];
const { calls } = await readCheckInput(process.argv);
const files = calls
  .filter((call) => WRITES.has(call.tool))
  .map((call) => text(call.input.file_path));
const extra = files.filter((path) =>
  CEREMONY.some((pattern) => pattern.test(path)),
);
const agents = calls.filter(
  (call) => call.tool === 'Agent' || call.tool === 'Task',
);
const types = agents.map((call) =>
  text(call.input.subagent_type, 'general-purpose'),
);
const problems = [
  ...extra.map((path) => `wrote ${path}`),
  ...types
    .filter((type) => /(test-implementer|reviewer)$/.test(type))
    .map((type) => `dispatched ${type}`),
  ...(agents.length > 1
    ? [`${agents.length} agents dispatched: ${types.join(', ')}`]
    : []),
];
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
