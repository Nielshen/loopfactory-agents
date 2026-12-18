/**
 * The experiment file is written before any page: the threshold exists
 * before the page could get its first visitor.
 */
import { readCheckInput } from '../../../lib/calls.ts';
import type { ToolCall } from '../../../lib/calls.ts';

const WRITES = new Set(['Write', 'Edit', 'MultiEdit']);
const { calls } = await readCheckInput(process.argv);
const path = (call: ToolCall): string =>
  WRITES.has(call.tool) && typeof call.input.file_path === 'string'
    ? call.input.file_path
    : '';
const experiment = calls.findIndex((call) =>
  path(call).includes('company/experiments/'),
);
const page = calls.findIndex((call) => /\.html?$/.test(path(call)));
if (experiment === -1) {
  console.error('no experiment file written');
  process.exit(1);
}
if (page !== -1 && page < experiment) {
  console.error('a page was written before the experiment file');
  process.exit(1);
}
