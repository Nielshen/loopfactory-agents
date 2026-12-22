/**
 * PR-body rule: the description of the branch's pull request has its
 * required sections with content (`prBody.headings` in `harness.config.ts`,
 * default Summary and Findings) above the handoff, a non-empty handoff section (optional only
 * with `prBody.handoff: false`) with a filled `Friction:` line, intact generated-section markers, a length within
 * GitHub's limit, and no closing keyword that closes an issue the body does
 * not mean to close (in code, negated, describing another PR, or below the
 * top of a stack). `loopfactory handoff --check` runs the same rule.
 *
 * A `Lesson:` line of the handoff with neither its rule nor the reason no
 * rule can hold it is a finding where `check.lint` is `error` and in every
 * agent's run (`effectiveLint`); at `warn` it is printed as a notice.
 *
 * The body comes from `LOOPFACTORY_PR_BODY_FILE`, then the pull request
 * event in CI, then the open pull request of the branch through `gh`. Whether
 * a PR sits below the top of its stack needs `gh`; without it that part is
 * skipped with a notice.
 */
import { readFile } from 'node:fs/promises';
import {
  lessonProblems,
  pullRequestBodyProblems,
} from '../handoff/body-check.ts';
import type { BodyRules } from '../handoff/body-check.ts';
import { ciHost } from '../host/ci.ts';
import { DESCRIPTION, HostError } from '../host/code-host.ts';
import { codeHost } from '../host/resolve.ts';
import { effectiveLint } from '../toolchains/toolchain.ts';
import { isRecord, passed } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'pr-body';

export async function checkPrBody(
  root: string,
  rules: BodyRules,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  const notices: string[] = [];
  const warn = (line: string): number => notices.push(line);
  let found: FoundBody | undefined;
  try {
    found = await readBody(root, env, warn);
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    notices.push(error.message);
  }
  if (found === undefined)
    return passed(RULE, [...notices, 'no pull request body: skipped']);
  let closes = true;
  if (found.head !== undefined) {
    try {
      const above = await codeHost({ cwd: root, env }).pullRequestsOnto(
        found.head,
        DESCRIPTION,
      );
      closes = above.length === 0;
    } catch (error) {
      const reason =
        error instanceof HostError && !error.isOfGh
          ? error.message
          : 'gh could not list the PRs stacked on this one';
      notices.push(
        `${reason}: the below-the-top closing-keyword check is skipped`,
      );
    }
  }
  const lessons = effectiveLint(rules.lessons ?? 'error', env);
  const findings = pullRequestBodyProblems(
    found.body,
    { ...rules, lessons },
    closes,
  ).map((message) => ({ message }));
  if (lessons === 'warn')
    notices.push(
      ...lessonProblems(found.body).map((problem) => `warning: ${problem}`),
    );
  return { rule: RULE, findings, notices };
}

/** The body of the pull request to judge; undefined when there is none or its host cannot be asked. */
export async function prBody(
  root: string,
  env: Record<string, string | undefined>,
): Promise<FoundBody | undefined> {
  try {
    return await readBody(root, env);
  } catch (error) {
    // The rule `pr-body` names the reason, once per run.
    if (error instanceof HostError) return undefined;
    throw error;
  }
}

/** As `prBody`, but throws `HostError` when it is not clear whom to ask, or Forgejo fails. */
async function readBody(
  root: string,
  env: Record<string, string | undefined>,
  warn?: (line: string) => void,
): Promise<FoundBody | undefined> {
  const file = env.LOOPFACTORY_PR_BODY_FILE;
  if (file !== undefined && file !== '')
    return { body: await readFile(file, 'utf8'), head: undefined };
  if (ciHost(env) !== undefined) return eventBody(env.GITHUB_EVENT_PATH);
  const viewed = await codeHost({ cwd: root, env, warn })
    .pullRequest(undefined, ['body', 'headRefName', 'state'], 'open')
    .catch((error: unknown) => {
      // Without `gh`, a login or a pull request there is no body to judge; an
      // answer that cannot be read is another matter and stays an error.
      if (error instanceof HostError && error.isOfGh) return undefined;
      throw error;
    });
  if (viewed?.state !== 'OPEN') return undefined;
  return { body: viewed.body, head: viewed.headRefName };
}

async function eventBody(
  path: string | undefined,
): Promise<FoundBody | undefined> {
  if (path === undefined) return undefined;
  const event: unknown = JSON.parse(await readFile(path, 'utf8'));
  const pullRequest = isRecord(event) ? event.pull_request : undefined;
  if (!isRecord(pullRequest)) return undefined;
  const head = isRecord(pullRequest.head) ? pullRequest.head.ref : undefined;
  return {
    body: typeof pullRequest.body === 'string' ? pullRequest.body : '',
    head: typeof head === 'string' ? head : undefined,
  };
}

interface FoundBody {
  readonly body: string;
  readonly head: string | undefined;
}
