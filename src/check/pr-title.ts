/**
 * PR-title rule: squash merges put only the PR title on `main`, so the title
 * is a Conventional Commit header (`type(scope)!: description`, at most 100
 * characters). It replaces a commit-message linter and its hook.
 */
import { readFile } from 'node:fs/promises';
import { ciHost } from '../host/ci.ts';
import { exec, isRecord, passed } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'pr-title';
const MAX_LENGTH = 100;
const TITLE_PATTERN =
  /^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\([a-z0-9._/-]+\))?!?: \S/;
/**
 * What marks a draft on Forgejo, which has no other draft state: its default
 * `WORK_IN_PROGRESS_PREFIXES`, in any letter case.
 */
const DRAFT_PREFIX = /^(?:WIP:|\[WIP\])\s*/i;

export function checkPrTitle(title: string | undefined): RuleResult {
  if (title === undefined)
    return passed(RULE, ['no pull request title: skipped']);
  if (!TITLE_PATTERN.test(title)) {
    const message = `"${title}" is not a Conventional Commit header, e.g. "feat(check): add the docs rule"`;
    return { rule: RULE, findings: [{ message }], notices: [] };
  }
  if (title.length > MAX_LENGTH) {
    const message = `title has ${title.length} characters, at most ${MAX_LENGTH}`;
    return { rule: RULE, findings: [{ message }], notices: [] };
  }
  return passed(RULE);
}

/**
 * The title from `--pr-title`, then `LOOPFACTORY_PR_TITLE`, then the pull
 * request event in CI, then the open pull request of the branch through `gh`.
 * In Forgejo Actions without the prefix of a draft: it is gone before a merge.
 */
export async function prTitle(
  source: TitleSource,
): Promise<string | undefined> {
  const title = await fullTitle(source);
  return ciHost(source.env) === 'forgejo'
    ? title?.replace(DRAFT_PREFIX, '')
    : title;
}

async function fullTitle(source: TitleSource): Promise<string | undefined> {
  if (source.explicit !== undefined) return source.explicit;
  const fromEnv = source.env.LOOPFACTORY_PR_TITLE;
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  if (ciHost(source.env) !== undefined)
    return eventTitle(source.env.GITHUB_EVENT_PATH);
  const viewed = await exec(
    ['gh', 'pr', 'view', '--json', 'title', '--jq', '.title'],
    {
      cwd: source.root,
    },
  );
  const title = viewed.stdout.trim();
  return viewed.code === 0 && title !== '' ? title : undefined;
}

async function eventTitle(
  path: string | undefined,
): Promise<string | undefined> {
  if (path === undefined) return undefined;
  let event: unknown;
  try {
    event = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read the pull request event: ${reason}`, {
      cause: error,
    });
  }
  const pullRequest = isRecord(event) ? event.pull_request : undefined;
  const title = isRecord(pullRequest) ? pullRequest.title : undefined;
  return typeof title === 'string' ? title : undefined;
}

interface TitleSource {
  readonly explicit?: string;
  readonly env: Record<string, string | undefined>;
  readonly root: string;
}
