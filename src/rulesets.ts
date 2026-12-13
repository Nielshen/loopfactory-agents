#!/usr/bin/env bun
/**
 * The server rules of docs/plan/security.md (section 14), written and checked through `gh api`:
 * the merge settings (squash only, no auto-merge, delete the merged branch), the approval rule for fork pull request workflows, the
 * ruleset for `main` and the two rulesets for release tags. Signed tags are not among them: no ruleset rule checks a tag's
 * signature; the release workflow does that.
 *
 *   bun src/rulesets.ts [apply] [--repo owner/name]   apply (idempotent)
 *   bun src/rulesets.ts --check [--repo owner/name]   report drift, read-only
 *
 * A private repo without a paid plan has no rulesets, and no private repo has
 * the fork approval rule. Both modes then change neither, print the deferral
 * and exit 3; the merge settings are still applied or checked. The deferral is recorded in docs/plan/unverified.md (section 20); going
 * public is blocked on an apply that exits 0.
 *
 * Exit codes: 0 applied or in sync; 1 drift; 2 usage or API error;
 * 3 rulesets deferred (everything else applied or in sync).
 */
import { exec } from './check/shared.ts';

export const STATUS_CHECK = 'check / check';
/** The job of `.github/workflows/trust-gate.yml`: green for the owner, waits for his approval otherwise. */
export const TRUST_GATE_CHECK = 'trust-gate';
export const DEFERRAL =
  'rulesets deferred: rulesets need a public repo or a paid plan; applied at the public switch';
export const EXIT = { ok: 0, drift: 1, error: 2, deferred: 3 } as const;

export const FORK_APPROVAL_DEFERRAL =
  'fork PR approval deferred: GitHub has it only on a public repo; applied at the public switch';

/**
 * Every workflow run of an outside collaborator's fork PR waits for the
 * owner's approval (section 14.1): a fork's own workflow could otherwise
 * report a job named `trust-gate` or `check` green before the owner saw it.
 */
export const FORK_APPROVAL = {
  approval_policy: 'all_external_contributors',
} as const;
const FORK_APPROVAL_PATH = 'actions/permissions/fork-pr-contributor-approval';
const PRIVATE_REPO_REFUSAL = /not allowed for private repositories/i;

/**
 * Merge settings of docs/plan/security.md (section 14): squash only, no
 * auto-merge, and a merged branch deleted, so merged branches do not pile up.
 */
export const MERGE_SETTINGS = {
  allow_auto_merge: false,
  allow_merge_commit: false,
  allow_rebase_merge: false,
  allow_squash_merge: true,
  delete_branch_on_merge: true,
} as const;

const GITHUB_ACTIONS_APP_ID = 15_368;
const REPOSITORY_ADMIN_ROLE_ID = 5;
const RELEASE_TAGS = 'refs/tags/v*';
const REPO_PATTERN = /^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/;
const PLAN_REFUSAL_PATTERN =
  /upgrade to github pro|make this repository public/i;

if (import.meta.main) {
  process.exit(await cli(process.argv.slice(2)));
}

export async function cli(args: readonly string[]): Promise<number> {
  const options = parseArgs(args);
  if (options === undefined) {
    console.error(
      'usage: bun src/rulesets.ts [apply | --check] [--repo owner/name]',
    );
    return EXIT.error;
  }
  const repo = options.repo ?? (await currentRepo());
  if (!isRepoName(repo)) {
    console.error(`not a repository name: ${repo}`);
    return EXIT.error;
  }
  return run(options.mode, repo, ghApi, {
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  });
}

/** Applies or checks the merge settings and every ruleset of `buildRulesets()`. */
export async function run(
  mode: Mode,
  repo: string,
  api: Api,
  io: Io,
): Promise<number> {
  const results: number[] = [];
  for (const sync of [syncSettings, syncForkApproval, syncRulesets]) {
    const result = await sync(mode, repo, api, io);
    if (result === EXIT.error) return EXIT.error;
    results.push(result);
  }
  if (results.includes(EXIT.drift)) return EXIT.drift;
  if (results.includes(EXIT.deferred)) return EXIT.deferred;
  if (mode === 'check') io.log('merge settings and rulesets in sync');
  return EXIT.ok;
}

async function syncSettings(
  mode: Mode,
  repo: string,
  api: Api,
  io: Io,
): Promise<number> {
  const current = await api('GET', `repos/${repo}`);
  if (current.status !== 200) return fail(io, 'reading repo settings', current);
  const drift = findSettingsDrift(current.body);
  if (drift.length === 0) return EXIT.ok;
  if (mode === 'check') {
    for (const line of drift) io.log(`drift: ${line}`);
    return EXIT.drift;
  }
  const written = await api('PATCH', `repos/${repo}`, MERGE_SETTINGS);
  if (written.status !== 200) return fail(io, 'writing repo settings', written);
  io.log('updated merge settings');
  return EXIT.ok;
}

async function syncForkApproval(
  mode: Mode,
  repo: string,
  api: Api,
  io: Io,
): Promise<number> {
  const path = `repos/${repo}/${FORK_APPROVAL_PATH}`;
  const current = await api('GET', path);
  if (isPrivateRepoRefusal(current)) {
    io.log(`${FORK_APPROVAL_DEFERRAL} (GitHub: ${detailOf(current)})`);
    return EXIT.deferred;
  }
  if (current.status !== 200)
    return fail(io, 'reading fork PR approval', current);
  const policy = isRecord(current.body)
    ? current.body.approval_policy
    : undefined;
  if (policy === FORK_APPROVAL.approval_policy) return EXIT.ok;
  if (mode === 'check') {
    io.log(
      `drift: fork PR approval: approval_policy should be ${FORK_APPROVAL.approval_policy}`,
    );
    return EXIT.drift;
  }
  const written = await api('PUT', path, FORK_APPROVAL);
  if (written.status !== 204 && written.status !== 200)
    return fail(io, 'writing fork PR approval', written);
  io.log('updated fork PR approval');
  return EXIT.ok;
}

async function syncRulesets(
  mode: Mode,
  repo: string,
  api: Api,
  io: Io,
): Promise<number> {
  const listed = await api('GET', `repos/${repo}/rulesets?per_page=100`);
  if (isPlanRefusal(listed)) return defer(io, listed);
  if (listed.status !== 200) return fail(io, 'listing rulesets', listed);
  const existing = parseRulesetList(listed.body);
  let result: number = EXIT.ok;
  for (const wanted of buildRulesets()) {
    const found = existing.find(
      (entry) => entry.name === wanted.name && entry.target === wanted.target,
    );
    const outcome = await syncRuleset(mode, repo, wanted, found, api, io);
    if (outcome === EXIT.error || outcome === EXIT.deferred) return outcome;
    if (outcome === EXIT.drift) result = EXIT.drift;
  }
  return result;
}

async function syncRuleset(
  mode: Mode,
  repo: string,
  wanted: Ruleset,
  found: ListedRuleset | undefined,
  api: Api,
  io: Io,
): Promise<number> {
  let drift = [`${wanted.name}: missing`];
  if (found !== undefined) {
    const detail = await api('GET', `repos/${repo}/rulesets/${found.id}`);
    if (detail.status !== 200)
      return fail(io, `reading ruleset ${wanted.name}`, detail);
    drift = findDrift(wanted, detail.body);
  }
  if (drift.length === 0) return EXIT.ok;
  if (mode === 'check') {
    for (const line of drift) io.log(`drift: ${line}`);
    return EXIT.drift;
  }
  const written =
    found === undefined
      ? await api('POST', `repos/${repo}/rulesets`, wanted)
      : await api('PUT', `repos/${repo}/rulesets/${found.id}`, wanted);
  if (isPlanRefusal(written)) return defer(io, written);
  if (written.status !== 200 && written.status !== 201) {
    return fail(io, `writing ruleset ${wanted.name}`, written);
  }
  io.log(
    `${found === undefined ? 'created' : 'updated'} ruleset ${wanted.name}`,
  );
  return EXIT.ok;
}

/**
 * The rulesets of docs/plan/security.md (section 14). `main`: a PR with no
 * required approval (a solo owner cannot approve his own PR) and the green
 * `check` and `trust-gate` jobs from GitHub Actions, no bypass; a foreign PR
 * waits in `trust-gate` until the owner approves it (section 14.1). Release tags: only a repository admin creates
 * them, and nobody moves or deletes them (a second ruleset, because a bypass
 * actor of one ruleset bypasses all of its rules).
 */
export function buildRulesets(): Ruleset[] {
  return [
    {
      name: 'main',
      target: 'branch',
      enforcement: 'active',
      bypass_actors: [],
      conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
      rules: [
        { type: 'deletion' },
        { type: 'non_fast_forward' },
        {
          type: 'pull_request',
          parameters: {
            required_approving_review_count: 0,
            require_code_owner_review: false,
            require_last_push_approval: false,
            dismiss_stale_reviews_on_push: false,
            required_review_thread_resolution: true,
            allowed_merge_methods: ['squash'],
          },
        },
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [
              { context: STATUS_CHECK, integration_id: GITHUB_ACTIONS_APP_ID },
              {
                context: TRUST_GATE_CHECK,
                integration_id: GITHUB_ACTIONS_APP_ID,
              },
            ],
          },
        },
      ],
    },
    {
      name: 'release-tags-create',
      target: 'tag',
      enforcement: 'active',
      bypass_actors: [
        {
          actor_id: REPOSITORY_ADMIN_ROLE_ID,
          actor_type: 'RepositoryRole',
          bypass_mode: 'always',
        },
      ],
      conditions: { ref_name: { include: [RELEASE_TAGS], exclude: [] } },
      rules: [{ type: 'creation' }],
    },
    {
      name: 'release-tags-immutable',
      target: 'tag',
      enforcement: 'active',
      bypass_actors: [],
      conditions: { ref_name: { include: [RELEASE_TAGS], exclude: [] } },
      rules: [
        { type: 'update' },
        { type: 'deletion' },
        { type: 'non_fast_forward' },
      ],
    },
  ];
}

/**
 * Differences between a wanted ruleset and the API's answer for it. Server
 * defaults the payload leaves out (extra parameters) are not drift; an extra
 * rule type is.
 */
export function findDrift(wanted: Ruleset, actual: unknown): string[] {
  if (!isRecord(actual)) return [`${wanted.name}: unreadable answer`];
  const drift: string[] = [];
  for (const key of [
    'target',
    'enforcement',
    'conditions',
    'bypass_actors',
  ] as const) {
    if (!matches(wanted[key], actual[key]))
      drift.push(`${wanted.name}: ${key} differs`);
  }
  const actualRules = Array.isArray(actual.rules)
    ? actual.rules.filter(isRecord)
    : [];
  for (const rule of wanted.rules) {
    const found = actualRules.find((candidate) => candidate.type === rule.type);
    if (found === undefined)
      drift.push(`${wanted.name}: rule ${rule.type} missing`);
    else if (!matches(rule.parameters ?? {}, found.parameters ?? {})) {
      drift.push(`${wanted.name}: rule ${rule.type} parameters differ`);
    }
  }
  for (const found of actualRules) {
    if (!wanted.rules.some((rule) => rule.type === found.type)) {
      drift.push(`${wanted.name}: extra rule ${String(found.type)}`);
    }
  }
  return drift;
}

/** Merge settings in the answer of `GET /repos/{owner}/{repo}` that differ. */
export function findSettingsDrift(actual: unknown): string[] {
  if (!isRecord(actual)) return ['repo settings: unreadable answer'];
  return Object.entries(MERGE_SETTINGS)
    .filter(([key, value]) => actual[key] !== value)
    .map(([key, value]) => `repo settings: ${key} should be ${String(value)}`);
}

/** True when GitHub refuses the fork approval rule because the repo is private. */
export function isPrivateRepoRefusal(response: ApiResponse): boolean {
  return (
    response.status === 422 && PRIVATE_REPO_REFUSAL.test(detailOf(response))
  );
}

/** The API's `errors` text when it is one, else its message. */
function detailOf(response: ApiResponse): string {
  if (isRecord(response.body) && typeof response.body.errors === 'string')
    return response.body.errors;
  return messageOf(response);
}

/** True when GitHub refuses rulesets because the repo is private on a free plan. */
export function isPlanRefusal(response: ApiResponse): boolean {
  return (
    response.status === 403 && PLAN_REFUSAL_PATTERN.test(messageOf(response))
  );
}

export function parseArgs(
  args: readonly string[],
): { mode: Mode; repo: string | undefined } | undefined {
  let mode: Mode | undefined;
  let repo: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const wantedMode =
      arg === '--check' ? 'check' : arg === 'apply' ? 'apply' : undefined;
    if (
      wantedMode !== undefined &&
      (mode === undefined || mode === wantedMode)
    ) {
      mode = wantedMode;
    } else if (
      arg === '--repo' &&
      repo === undefined &&
      args[index + 1] !== undefined
    ) {
      repo = args[index + 1];
      index += 1;
    } else return undefined;
  }
  return { mode: mode ?? 'apply', repo };
}

/** `owner/name` with GitHub's characters; never `.` or `..` as the name. */
export function isRepoName(value: string): boolean {
  return REPO_PATTERN.test(value);
}

function defer(io: Io, response: ApiResponse): number {
  io.log(`${DEFERRAL} (GitHub: ${messageOf(response)})`);
  return EXIT.deferred;
}

function fail(io: Io, action: string, response: ApiResponse): number {
  io.error(
    `${action} failed: HTTP ${response.status} ${messageOf(response)}`.trimEnd(),
  );
  return EXIT.error;
}

function parseRulesetList(body: unknown): ListedRuleset[] {
  if (!Array.isArray(body)) return [];
  return body.filter(isRecord).flatMap((entry) => {
    const { id, name, target } = entry;
    return typeof id === 'number' &&
      typeof name === 'string' &&
      typeof target === 'string'
      ? [{ id, name, target }]
      : [];
  });
}

/**
 * `wanted` is contained in `actual`: objects by key, arrays as sets of the
 * same size whose every wanted element matches some actual element.
 */
function matches(wanted: unknown, actual: unknown): boolean {
  if (Array.isArray(wanted)) {
    return (
      Array.isArray(actual) &&
      actual.length === wanted.length &&
      wanted.every((item) =>
        actual.some((candidate) => matches(item, candidate)),
      )
    );
  }
  if (isRecord(wanted)) {
    return (
      isRecord(actual) &&
      Object.entries(wanted).every(([key, value]) =>
        matches(value, actual[key]),
      )
    );
  }
  return wanted === actual;
}

function messageOf(response: ApiResponse): string {
  if (isRecord(response.body) && typeof response.body.message === 'string') {
    return response.body.message;
  }
  return response.error ?? '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function currentRepo(): Promise<string> {
  const fromEnv = process.env.GITHUB_REPOSITORY;
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const result = await exec(
    ['gh', 'repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
    { cwd: process.cwd() },
  );
  if (result.code !== 0) process.stderr.write(result.stderr);
  return result.stdout.trim();
}

/**
 * `Api` through the `gh` CLI, so the token never passes through this script.
 * When gh fails before any HTTP answer (not logged in, no network), its exit
 * code and stderr come back in `error` with status 0.
 */
async function ghApi(
  method: Method,
  path: string,
  body?: object,
): Promise<ApiResponse> {
  const args = ['gh', 'api', '--include', '--method', method, path];
  if (body !== undefined) args.push('--input', '-');
  const result = await exec(args, {
    cwd: process.cwd(),
    ...(body === undefined ? {} : { stdin: JSON.stringify(body) }),
  });
  const response = parseGhOutput(result.stdout);
  if (result.code !== 0 && response.status === 0) {
    return {
      ...response,
      error: `gh exited ${result.code}: ${result.stderr.trim()}`,
    };
  }
  return response;
}

/** Splits the output of `gh api --include` into status and parsed body. */
export function parseGhOutput(output: string): ApiResponse {
  const statusLine = /^HTTP\/\S+ (\d{3})/.exec(output);
  const status = statusLine?.[1] === undefined ? 0 : Number(statusLine[1]);
  const split = /\r?\n\r?\n/.exec(output);
  const raw =
    split === null ? '' : output.slice(split.index + split[0].length).trim();
  return { status, body: parseJson(raw) };
}

function parseJson(raw: string): unknown {
  if (raw === '') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return raw;
  }
}

export type Mode = 'apply' | 'check';

export interface Io {
  log: (line: string) => void;
  error: (line: string) => void;
}

export type Api = (
  method: Method,
  path: string,
  body?: object,
) => Promise<ApiResponse>;

export type Method = 'GET' | 'PATCH' | 'POST' | 'PUT';

export interface ApiResponse {
  status: number;
  body: unknown;
  error?: string;
}

export interface Ruleset {
  name: string;
  target: 'branch' | 'tag';
  enforcement: 'active';
  bypass_actors: BypassActor[];
  conditions: { ref_name: { include: string[]; exclude: string[] } };
  rules: Rule[];
}

interface BypassActor {
  actor_id: number;
  actor_type: 'RepositoryRole';
  bypass_mode: 'always';
}

interface Rule {
  type: string;
  parameters?: Record<string, unknown>;
}

interface ListedRuleset {
  id: number;
  name: string;
  target: string;
}
