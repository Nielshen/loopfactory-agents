/**
 * What a product's `.forgejo/workflows/check.yml` says to the `pins` rule: the
 * jobs that call the harness's check workflow, each with its pin, and what
 * cannot be read or runs no check at all. It is read as YAML, as the runner
 * reads it, so quotes, another scheme or a server under a path of its host
 * hide no call.
 */
import type { WorkflowPin } from './pins.ts';
import { isRecord } from './shared.ts';

/**
 * A call of another repo's workflow: owner and name, the file, the ref.
 * Forgejo also takes the full address on another server.
 */
const CALL =
  /^(?:https?:\/\/[^\s@]+\/)?([\w.-]+\/[\w.-]+)\/\.(?:github|forgejo|gitea)\/workflows\/([^\s@]+)@(\S+)$/;
const CHECK_FILE = /^check\.ya?ml$/;

export function forgejoPins(text: string): ForgejoPins {
  const jobs = jobsOf(text);
  if (jobs === undefined)
    return { calls: [], problems: ['cannot be read: no mapping of jobs'] };
  const calls: ForgejoCall[] = [];
  const problems: string[] = [];
  let checks = false;
  for (const [job, value] of Object.entries(jobs)) {
    if (!isRecord(value)) continue;
    const { uses, steps } = value;
    if (Array.isArray(steps) && steps.some(runsCheck)) checks = true;
    if (uses === undefined || isLocal(uses)) continue;
    const call = typeof uses === 'string' ? CALL.exec(uses) : null;
    if (typeof uses !== 'string' || call === null) {
      problems.push(
        `job ${job}: the workflow it calls cannot be read (${String(uses)}); write <owner>/<repo>/.github/workflows/check.yml@<sha>`,
      );
      continue;
    }
    const [, repo = '', file = '', sha = ''] = call;
    if (CHECK_FILE.test(file))
      calls.push({ job, pin: { repo, sha, tag: tagAfter(text, uses) } });
  }
  if (!checks && calls.length === 0 && problems.length === 0)
    problems.push(
      "runs no check: call the harness's check workflow, or run `bun run check` in a step",
    );
  return { calls, problems };
}

function jobsOf(text: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(text);
  } catch {
    return undefined;
  }
  const jobs = isRecord(parsed) ? parsed.jobs : undefined;
  return isRecord(jobs) ? jobs : undefined;
}

/** Whether a step's script names a `check` outside a comment (`bun run check`, `loopfactory check`). */
function runsCheck(step: unknown): boolean {
  return (
    isRecord(step) &&
    typeof step.run === 'string' &&
    step.run
      .split('\n')
      .some((line) => /(?:^|\s)check\b/.test(line.replace(/(?:^|\s)#.*/, '')))
  );
}

/** A workflow of the same repo holds no pin of its own here. */
function isLocal(uses: unknown): boolean {
  return typeof uses === 'string' && uses.startsWith('./');
}

/** The tag in the comment after a call, which the parsed YAML no longer has. */
function tagAfter(text: string, uses: string): string | undefined {
  for (const line of text.split('\n')) {
    const at = line.indexOf(uses);
    if (at === -1 || line.trimStart().startsWith('#')) continue;
    return /^["']?[ \t]+#[ \t]*(v\S+)/.exec(line.slice(at + uses.length))?.[1];
  }
  return undefined;
}

export interface ForgejoPins {
  readonly calls: readonly ForgejoCall[];
  /** What is wrong with the file itself, as the end of a sentence about it. */
  readonly problems: readonly string[];
}

interface ForgejoCall {
  readonly job: string;
  readonly pin: WorkflowPin;
}
