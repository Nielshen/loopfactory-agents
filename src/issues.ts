/**
 * `loopfactory issues` (docs/plan/build/step-13-quality-tools.md): issues as
 * code. Issues and milestones are authored as markdown drafts with
 * frontmatter in the product's drafts folder and only reach GitHub after
 * their PR is merged; nobody creates them by hand.
 *
 *   loopfactory issues sync    create or update an issue per open draft
 *   loopfactory issues check   advisory: compare the drafts with GitHub
 *
 * A draft is a top-level `.md` file of the folder (default `docs/issues`)
 * whose frontmatter `type` is `Issue` (both set in the `issues` section of
 * `harness.config.ts`), with `id` (the file name), `title`, and optional
 * `milestone` and `labels`. Each issue body carries a hidden
 * `<!-- sync-id: <id> -->` marker, matched on re-runs, so the same draft
 * maps to the same issue. The PR that closes an issue deletes its draft; a
 * leftover draft of a closed issue is skipped by `sync` and named by
 * `check`. The labels the config lists are created or updated before any
 * issue is written.
 *
 * Every GitHub call goes through the `gh` CLI. The repo is
 * `GITHUB_REPOSITORY`, else `gh repo view`.
 *
 * Exit codes: `sync` 0 done, 1 a GitHub call or a draft failed, 2 usage
 * error; `check` is advisory and always exits 0 (warnings on stderr).
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { exec, ghTimeoutMs } from './check/shared.ts';
import { configSection } from './harness-config.ts';
import {
  actionFor,
  issueRecords,
  issueSettings,
  markerFor,
  parseFrontmatter,
} from './issues/drafts.ts';
import type { IssueSettings, RemoteIssue } from './issues/drafts.ts';
import { gitIn } from './quality/git.ts';
import type { Env } from './quality/git.ts';

const USAGE = 'usage: loopfactory issues <sync | check>';
/** The time the advisory check gives GitHub, in total. */
const CHECK_DEADLINE_MS = 10_000;
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export async function issues(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const [verb, ...rest] = args;
  if ((verb !== 'sync' && verb !== 'check') || rest.length > 0) {
    io.error(USAGE);
    return 2;
  }
  const root = await gitIn(cwd, env)
    .run(['rev-parse', '--show-toplevel'])
    .then((out) => out.trim())
    .catch(() => cwd);
  const gh = ghRunner(root, env);
  if (verb === 'check') {
    try {
      await checkLifecycle(root, gh, env, io, Date.now() + CHECK_DEADLINE_MS);
    } catch (error) {
      io.error(
        `warning: GitHub lifecycle check unavailable: ${errorText(error)}`,
      );
    }
    return 0;
  }
  try {
    await sync(root, gh, env, io);
    return 0;
  } catch (error) {
    io.error(`issues: ${errorText(error)}`);
    return 1;
  }
}

/** Creates or updates an issue per open draft; skips drafts of closed issues. */
async function sync(cwd: string, gh: Gh, env: Env, io: Io): Promise<void> {
  const settings = issueSettings(await configSection(cwd, 'issues'));
  const repo = await repository(gh, env, undefined);
  for (const label of settings.labels)
    await gh(
      [
        'label',
        'create',
        label.name,
        '--repo',
        repo,
        '--description',
        label.description,
        '--color',
        label.color,
        '--force',
      ],
      undefined,
    );
  const files = await draftFiles(cwd, settings);
  const remote = await trustedIssues(gh, repo, env, settings, io, undefined);
  const milestones = new Map<string, number>();
  const counts = {
    created: 0,
    updated: 0,
    closed: 0,
    skipped: 0,
    noMilestone: 0,
  };
  for (const file of files) {
    const raw = await readFile(join(cwd, settings.dir, file), 'utf8');
    if (!raw.trimStart().startsWith('---')) {
      io.log(`skipped ${file}: no frontmatter (not an issue draft)`);
      counts.skipped += 1;
      continue;
    }
    const { fm, body } = parseFrontmatter(raw, settings.type);
    if (fm.type !== settings.type) {
      io.log(
        `skipped ${file}: type is ${fm.type ?? 'missing'}, not "${settings.type}"`,
      );
      counts.skipped += 1;
      continue;
    }
    if (fm.id !== file.slice(0, -'.md'.length))
      throw new Error(
        `${settings.dir}/${file}: the issue id ${fm.id} must match the file name`,
      );
    const existing = remote.find((issue) =>
      issue.body.includes(markerFor(fm.id)),
    );
    if (actionFor(existing?.state) === 'closed') {
      counts.closed += 1;
      io.log(`closed: ${fm.id} (delete ${settings.dir}/${fm.id}.md in a PR)`);
      continue;
    }
    let milestone: number | null = null;
    if (fm.milestone === undefined) {
      io.error(`warning: ${file} has no milestone`);
      counts.noMilestone += 1;
    } else {
      milestone =
        milestones.get(fm.milestone) ??
        (await ensureMilestone(gh, repo, fm.milestone, io));
      milestones.set(fm.milestone, milestone);
    }
    const payload = {
      title: fm.title,
      body: `${body}\n\n${markerFor(fm.id)}`,
      milestone,
      labels: fm.labels,
    };
    if (existing === undefined) {
      const created = await api(gh, 'POST', `repos/${repo}/issues`, payload);
      const number = numberOf(created);
      remote.push({
        number,
        state: 'open',
        body: payload.body,
        author: '',
        association: '',
      });
      counts.created += 1;
      io.log(`created #${String(number)}: ${fm.title}`);
    } else {
      await api(
        gh,
        'PATCH',
        `repos/${repo}/issues/${String(existing.number)}`,
        payload,
      );
      counts.updated += 1;
      io.log(`updated #${String(existing.number)}: ${fm.title}`);
    }
  }
  io.log(
    `sync done: ${String(counts.created)} created, ${String(counts.updated)} updated, ${String(counts.closed)} closed, ${String(counts.skipped)} skipped, ${String(counts.noMilestone)} without milestone (${String(files.length)} files)`,
  );
}

/** Advisory comparison of the open drafts with GitHub; never changes a file or an issue. */
async function checkLifecycle(
  cwd: string,
  gh: Gh,
  env: Env,
  io: Io,
  deadline: number,
): Promise<void> {
  const settings = issueSettings(await configSection(cwd, 'issues'));
  const drafts: string[] = [];
  for (const file of await draftFiles(cwd, settings)) {
    const path = `${settings.dir}/${file}`;
    try {
      const { fm } = parseFrontmatter(
        await readFile(join(cwd, path), 'utf8'),
        settings.type,
      );
      if (fm.type !== settings.type) continue;
      if (fm.id !== file.slice(0, -'.md'.length))
        throw new Error('issue id must match the file name');
      drafts.push(fm.id);
    } catch (error) {
      io.error(`warning: ${path}: ${errorText(error)}`);
    }
  }
  if (drafts.length === 0) return;
  const repo = await repository(gh, env, deadline);
  const remote = await trustedIssues(gh, repo, env, settings, io, deadline);
  for (const id of drafts) {
    const path = `${settings.dir}/${id}.md`;
    const matches = remote.filter((issue) =>
      issue.body.includes(markerFor(id)),
    );
    if (matches.length > 1)
      io.error(`warning: ambiguous remote state for ${id}`);
    else if (matches[0] === undefined)
      io.error(`warning: ${path} is not published yet (published on merge)`);
    else if (matches[0].state === 'closed')
      io.error(
        `warning: issue for ${path} is closed; delete the draft in a PR`,
      );
  }
}

/** The top-level `.md` files of the drafts folder except `index.md`, sorted. */
async function draftFiles(
  cwd: string,
  settings: IssueSettings,
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(cwd, settings.dir), { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return [];
    throw error;
  }
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith('.md') &&
        entry.name !== 'index.md',
    )
    .map((entry) => entry.name)
    .toSorted();
}

async function repository(
  gh: Gh,
  env: Env,
  deadline: number | undefined,
): Promise<string> {
  const fromEnv = env.GITHUB_REPOSITORY;
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  return (
    await gh(
      ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
      deadline,
    )
  ).trim();
}

/**
 * The issues sync may match: those whose author owns, is a member of or
 * collaborates on the repo, is the identity `gh` runs as, the Actions bot in
 * a workflow, or is listed in `issues.authors`. Anyone can open an issue
 * that carries a sync marker; such an issue is named and ignored.
 */
async function trustedIssues(
  gh: Gh,
  repo: string,
  env: Env,
  settings: IssueSettings,
  io: Io,
  deadline: number | undefined,
): Promise<RemoteIssue[]> {
  const all = await listIssues(gh, repo, deadline);
  const identity = await gh(['api', 'user', '--jq', '.login'], deadline)
    .then((out) => out.trim())
    .catch(() => '');
  const trusted = new Set([
    ...settings.authors,
    ...(identity === '' ? [] : [identity]),
    ...(env.GITHUB_ACTIONS === 'true' ? ['github-actions[bot]'] : []),
  ]);
  return all.filter((issue) => {
    if (
      TRUSTED_ASSOCIATIONS.has(issue.association) ||
      trusted.has(issue.author)
    )
      return true;
    if (issue.body.includes('<!-- sync-id:'))
      io.error(
        `warning: issue #${String(issue.number)} by ${issue.author || 'an unknown author'} carries a sync-id, but its author is not trusted; ignored`,
      );
    return false;
  });
}

async function listIssues(
  gh: Gh,
  repo: string,
  deadline: number | undefined,
): Promise<RemoteIssue[]> {
  const out = await gh(
    [
      'api',
      '--method',
      'GET',
      `repos/${repo}/issues?state=all&per_page=100`,
      '--paginate',
      '--slurp',
    ],
    deadline,
  );
  return issueRecords(JSON.parse(out));
}

async function ensureMilestone(
  gh: Gh,
  repo: string,
  title: string,
  io: Io,
): Promise<number> {
  const pages: unknown = JSON.parse(
    await gh(
      [
        'api',
        '--method',
        'GET',
        `repos/${repo}/milestones?state=all&per_page=100`,
        '--paginate',
        '--slurp',
      ],
      undefined,
    ),
  );
  if (Array.isArray(pages))
    for (const milestone of pages.flat() as unknown[])
      if (
        typeof milestone === 'object' &&
        milestone !== null &&
        'title' in milestone &&
        milestone.title === title
      )
        return numberOf(milestone);
  const created = numberOf(
    await api(gh, 'POST', `repos/${repo}/milestones`, { title, state: 'open' }),
  );
  io.log(`created milestone "${title}" (#${String(created)})`);
  return created;
}

async function api(
  gh: Gh,
  method: string,
  path: string,
  payload?: object,
): Promise<unknown> {
  const out = await gh(
    [
      'api',
      '--method',
      method,
      path,
      ...(payload === undefined ? [] : ['--input', '-']),
    ],
    undefined,
    payload === undefined ? undefined : JSON.stringify(payload),
  );
  return out.trim() === '' ? undefined : (JSON.parse(out) as unknown);
}

function numberOf(value: unknown): number {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('number' in value) ||
    typeof value.number !== 'number'
  )
    throw new Error('GitHub returned no number');
  return value.number;
}

/**
 * Runs `gh`, killed at the deadline or after `ghTimeoutMs` (longer for a
 * paginated listing), whichever comes first; throws with its message on a non-zero exit.
 */
function ghRunner(cwd: string, env: Env): Gh {
  return async (args, deadline, stdin) => {
    const limit = ghTimeoutMs(args);
    const remaining = deadline === undefined ? limit : deadline - Date.now();
    if (remaining <= 0) throw new Error('GitHub deadline exceeded');
    const result = await exec(['gh', ...args], {
      cwd,
      env,
      ...(stdin === undefined ? {} : { stdin }),
      timeoutMs: Math.min(remaining, limit),
    });
    if (result.code !== 0)
      throw new Error(
        `gh ${args.slice(0, 2).join(' ')} failed: ${result.stderr.trim() || result.stdout.trim() || 'timed out'}`,
      );
    return result.stdout;
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Gh = (
  args: readonly string[],
  deadline: number | undefined,
  stdin?: string,
) => Promise<string>;
