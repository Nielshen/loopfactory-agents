/**
 * Reviewer-agent runs from the Claude Code session transcripts on this
 * machine (docs/plan/self-improvement.md, section 10): reviews run as
 * subagents and leave no GitHub review, so `loopfactory metrics` counts each
 * `Agent` call of a reviewer (`reviewer` or `<plugin>:reviewer`) with the
 * branch and working directory of the session that made it. Names, times and
 * numbers only: no prompt and no tool input leave this module.
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { isRecord } from '../check/shared.ts';
import { lineEvents } from '../usage/transcript.ts';
import { safeBranch } from './tokens.ts';

/** The agent type of a reviewer, bare or under a plugin's namespace. */
const REVIEWER = /^(?:[\w-]+:)?reviewer$/;
const TOOL_USE = '"tool_use"';

/** The reviewer runs of the given transcript files, each call once. */
export async function scanReviewRuns(
  files: readonly string[],
): Promise<ReviewScan> {
  const seen = new Set<string>();
  const runs: ReviewRun[] = [];
  let skipped = 0;
  for (const file of files) {
    const found = await fileRuns(file).catch(() => undefined);
    if (found === undefined) {
      skipped += 1;
      continue;
    }
    for (const run of found) {
      if (seen.has(run.key)) continue;
      seen.add(run.key);
      runs.push(run);
    }
  }
  return { runs, skipped };
}

async function fileRuns(file: string): Promise<ReviewRun[]> {
  const runs: ReviewRun[] = [];
  const lines = createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  });
  for await (const line of lines) runs.push(...lineReviewRuns(line));
  return runs;
}

/**
 * The reviewer-agent calls of one transcript line; none for a line that
 * makes no such call, belongs to an eval run or has no valid time.
 */
export function lineReviewRuns(line: string): ReviewRun[] {
  if (!line.includes(TOOL_USE)) return [];
  const calls = lineEvents(line).filter(
    (event) => event.kind === 'agent' && REVIEWER.test(event.item),
  );
  if (calls.length === 0) return [];
  const record: unknown = JSON.parse(line);
  if (!isRecord(record) || typeof record.timestamp !== 'string') return [];
  const time = Date.parse(record.timestamp);
  if (Number.isNaN(time)) return [];
  return calls.map((call) => ({
    key: call.key,
    branch: safeBranch(record.gitBranch),
    cwd: call.cwd,
    time,
  }));
}

/** The runs of a scan, and how many files could not be read. */
export interface ReviewScan {
  runs: ReviewRun[];
  skipped: number;
}

/** One reviewer-agent call: where and when, nothing of what it was asked. */
export interface ReviewRun {
  /** Dedupe key: the tool call's id. */
  key: string;
  branch: string;
  cwd: string;
  /** Milliseconds since the epoch. */
  time: number;
}
