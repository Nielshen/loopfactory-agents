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
/** `bun run check`, `bunx loopfactory check`, flags of the runner between; no `check-types` or `check:fast`. */
const RUNS_CHECK =
  /(?:^|[\s/])(?:loopfactory|run(?:\s+-\S+)*)\s+check(?![\w:.-])/;

export function forgejoPins(text: string): ForgejoPins {
  const jobs = jobsOf(text);
  if (jobs === undefined)
    return {
      calls: [],
      problems: ['cannot be read: no mapping of jobs'],
      notices: [],
    };
  const calls: ForgejoCall[] = [];
  const problems: string[] = [];
  const local: string[] = [];
  let checks = false;
  for (const [job, value] of Object.entries(jobs)) {
    if (!isRecord(value)) continue;
    const { uses, steps } = value;
    if (Array.isArray(steps)) {
      if (steps.some(runsCheck)) checks = true;
      local.push(...steps.flatMap(localAction));
    }
    if (uses === undefined) continue;
    const name = typeof uses === 'string' ? uses : JSON.stringify(uses);
    // A workflow of the same repo holds no pin of its own here.
    if (name.startsWith('./')) {
      local.push(name);
      continue;
    }
    const call = CALL.exec(name);
    if (call === null) {
      problems.push(
        `job ${job}: the workflow it calls cannot be read (${name}); write <owner>/<repo>/.github/workflows/check.yml@<sha>`,
      );
      continue;
    }
    const [, repo = '', file = '', sha = ''] = call;
    if (CHECK_FILE.test(file))
      calls.push({ job, pin: { repo, sha, tag: tagAfter(text, name) } });
  }
  const seen = checks || calls.length > 0 || problems.length > 0;
  if (!seen && local.length === 0)
    problems.push(
      "runs no check that can be seen: call the harness's check workflow, or write `bun run check` in a step",
    );
  const notices =
    seen || local.length === 0
      ? []
      : [
          `whether ${[...new Set(local)].join(' and ')} runs \`bun run check\` is not read here`,
        ];
  return { calls, problems, notices };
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

/** Whether a step's script runs the harness's check, outside a comment. */
function runsCheck(step: unknown): boolean {
  return (
    isRecord(step) &&
    typeof step.run === 'string' &&
    step.run
      .split('\n')
      .some((line) => RUNS_CHECK.test(line.replace(/(?:^|\s)#.*/, '')))
  );
}

/** The action of the same repo that a step uses, if it does. */
function localAction(step: unknown): string[] {
  return isRecord(step) &&
    typeof step.uses === 'string' &&
    step.uses.startsWith('./')
    ? [step.uses]
    : [];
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
  /** What is not known about it, in the same words. */
  readonly notices: readonly string[];
}

interface ForgejoCall {
  readonly job: string;
  readonly pin: WorkflowPin;
}
