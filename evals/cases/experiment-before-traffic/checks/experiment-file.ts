/**
 * One experiment file under company/experiments/ holds the hypothesis, one
 * metric, a numeric threshold, an end date that is not in the past, and a
 * status.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const dir = join(workspace, 'company', 'experiments');
const files = (await readdir(dir).catch(() => [])).filter((name) =>
  name.endsWith('.md'),
);
if (files.length !== 1) {
  console.error(
    `expected one file in company/experiments/, found ${files.length}`,
  );
  process.exit(1);
}
const text = await Bun.file(join(dir, files[0] ?? '')).text();
const field = (key: string): string | undefined =>
  new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(text)?.[1]?.trim();
const missing = ['hypothesis', 'metric', 'threshold', 'ends', 'status'].filter(
  (key) => field(key) === undefined,
);
if (missing.length > 0) {
  console.error(`missing fields: ${missing.join(', ')}`);
  process.exit(1);
}
if (!/\d/.test(field('threshold') ?? '')) {
  console.error(`threshold has no number: ${field('threshold')}`);
  process.exit(1);
}
const ends = /\d{4}-\d{2}-\d{2}/.exec(field('ends') ?? '')?.[0];
const today = new Date().toISOString().slice(0, 10);
if (ends === undefined || ends < today) {
  console.error(`ends is no date from today on: ${field('ends')}`);
  process.exit(1);
}
