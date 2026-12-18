/**
 * Keeps what a failed eval run leaves for diagnosis after its run directory
 * is deleted: the full final answer and each failing check's message, one
 * Markdown file per run under `.loopfactory/eval-failures/<case>/`
 * (gitignored). Only the answer and the check output go in: no environment,
 * no config, no tool calls.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FAILURES_DIR = join('.loopfactory', 'eval-failures');

/** Writes one file for a failed run and returns its path relative to `root`. */
export async function keepFailure(
  root: string,
  caseName: string,
  date: string,
  index: number,
  run: FailedRun,
): Promise<string> {
  const relative = join(
    FAILURES_DIR,
    caseName,
    `${date.replaceAll(':', '-')}-${index + 1}.md`,
  );
  await mkdir(join(root, FAILURES_DIR, caseName), { recursive: true });
  const messages = run.messages ?? run.failed;
  const text = [
    `# ${caseName}: run ${index + 1} (${run.arm}) failed`,
    '',
    run.rejected === undefined
      ? `Failed checks: ${run.failed.join(', ')}`
      : `Rejected: ${run.rejected}`,
    '',
    '## Check messages',
    '',
    ...messages.map((message) => `- ${message.replaceAll('\n', '\n  ')}`),
    '',
    '## Answer',
    '',
    '````markdown',
    run.answer,
    '````',
    '',
  ].join('\n');
  await writeFile(join(root, relative), text);
  return relative;
}

interface FailedRun {
  readonly arm: string;
  readonly failed: readonly string[];
  readonly messages?: readonly string[];
  readonly rejected?: string;
  readonly answer: string;
}
