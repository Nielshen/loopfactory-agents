import { describe, expect, test } from 'bun:test';
import {
  DEFERRAL,
  EXIT,
  FORK_APPROVAL,
  FORK_APPROVAL_DEFERRAL,
  STATUS_CHECK,
  TRUST_GATE_CHECK,
  buildRulesets,
  findDrift,
  isPlanRefusal,
  isPrivateRepoRefusal,
  isRepoName,
  parseArgs,
  parseGhOutput,
  run,
} from './rulesets.ts';
import type { Api, ApiResponse, Method, Mode, Ruleset } from './rulesets.ts';

// Recorded from `gh api --include repos/<owner>/<private repo>/rulesets` on a
// free plan, 2026-12-02 (headers other than the content type dropped).
const PLAN_REFUSAL = parseGhOutput(
  await Bun.file(
    new URL('fixtures/rulesets-plan-refusal.txt', import.meta.url),
  ).text(),
);
// Recorded from `gh api --include repos/<owner>/<private repo>/actions/permissions/
// fork-pr-contributor-approval`, 2026-12-12 (headers other than the content type dropped).
const PRIVATE_REFUSAL = parseGhOutput(
  await Bun.file(
    new URL('fixtures/fork-approval-private-refusal.txt', import.meta.url),
  ).text(),
);
const REPO = 'owner/repo';
/** GitHub's default fork approval policy of a public repo. */
const FORK_APPROVAL_DEFAULT: object = JSON.parse(
  '{"approval_policy": "first_time_contributors"}',
) as object;

/** GitHub's merge settings of a new repo. */
const GITHUB_DEFAULTS = {
  allow_auto_merge: false,
  allow_merge_commit: true,
  allow_rebase_merge: true,
  allow_squash_merge: true,
  delete_branch_on_merge: false,
};

describe('buildRulesets', () => {
  test('main needs a PR with no approval and the check and trust-gate jobs from Actions, with no bypass', () => {
    const main = rulesetNamed('main');
    expect(main.target).toBe('branch');
    expect(main.bypass_actors).toEqual([]);
    expect(main.conditions.ref_name.include).toEqual(['~DEFAULT_BRANCH']);
    expect(parametersOf(main, 'pull_request')).toMatchObject({
      require_code_owner_review: false,
      required_approving_review_count: 0,
      require_last_push_approval: false,
      allowed_merge_methods: ['squash'],
    });
    expect(parametersOf(main, 'required_status_checks')).toEqual({
      strict_required_status_checks_policy: false,
      required_status_checks: [
        { context: STATUS_CHECK, integration_id: 15_368 },
        { context: TRUST_GATE_CHECK, integration_id: 15_368 },
      ],
    });
    expect(TRUST_GATE_CHECK).toBe('trust-gate');
  });

  test('only an admin creates release tags, and nobody moves or deletes them', () => {
    const create = rulesetNamed('release-tags-create');
    const immutable = rulesetNamed('release-tags-immutable');
    for (const ruleset of [create, immutable]) {
      expect(ruleset.target).toBe('tag');
      expect(ruleset.conditions.ref_name.include).toEqual(['refs/tags/v*']);
    }
    expect(create.rules.map((rule) => rule.type)).toEqual(['creation']);
    expect(create.bypass_actors).toEqual([
      { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
    ]);
    expect(immutable.rules.map((rule) => rule.type).sort()).toEqual([
      'deletion',
      'non_fast_forward',
      'update',
    ]);
    expect(immutable.bypass_actors).toEqual([]);
  });
});

describe('the plan refusal', () => {
  test('the recorded answer is recognised, another 403 is not', () => {
    expect(PLAN_REFUSAL.status).toBe(403);
    expect(isPlanRefusal(PLAN_REFUSAL)).toBe(true);
    const other = {
      status: 403,
      body: { message: 'Resource not accessible by integration' },
    };
    expect(isPlanRefusal(other)).toBe(false);
  });

  test.each(['check', 'apply'] as const)(
    '%s writes no ruleset, prints the deferral and exits 3',
    async (mode) => {
      const server = new FakeServer({
        refuseRulesets: true,
        settings: SETTINGS_IN_SYNC,
      });
      const result = await runOn(server, mode);
      expect(result.code).toBe(EXIT.deferred);
      expect(result.out).toEqual([
        `${FORK_APPROVAL_DEFERRAL} (GitHub: Fork PR approval is not allowed for private repositories.)`,
        `${DEFERRAL} (GitHub: ${messageOf(PLAN_REFUSAL)})`,
      ]);
      expect(server.writes()).toEqual([]);
    },
  );

  test('apply still sets the merge settings', async () => {
    const server = new FakeServer({ refuseRulesets: true });
    expect((await runOn(server, 'apply')).code).toBe(EXIT.deferred);
    expect(server.writes().map(([method]) => method)).toEqual(['PATCH']);
    expect(server.settings).toMatchObject({
      allow_merge_commit: false,
      allow_auto_merge: false,
    });
  });

  test('a refusal of the write after a listing that worked', async () => {
    const server = new FakeServer({ refuseRulesetWrites: true });
    const result = await runOn(server, 'apply');
    expect(result.code).toBe(EXIT.deferred);
    expect(result.out.at(-1)).toStartWith(DEFERRAL);
    expect(server.rulesets.size).toBe(0);
  });
});

describe('fork PR approval', () => {
  test('the recorded private-repo answer is recognised, another 422 is not', () => {
    expect(PRIVATE_REFUSAL.status).toBe(422);
    expect(isPrivateRepoRefusal(PRIVATE_REFUSAL)).toBe(true);
    expect(
      isPrivateRepoRefusal({
        status: 422,
        body: { message: 'Validation Failed' },
      }),
    ).toBe(false);
  });

  test('apply asks approval for every outside collaborator, check then is in sync', async () => {
    const server = new FakeServer({ settings: SETTINGS_IN_SYNC });
    await runOn(server, 'apply');
    expect(server.forkApproval).toEqual(FORK_APPROVAL);
    server.forkApproval = FORK_APPROVAL_DEFAULT;
    const drifted = await runOn(server, 'check');
    expect(drifted.code).toBe(EXIT.drift);
    expect(drifted.out).toEqual([
      'drift: fork PR approval: approval_policy should be all_external_contributors',
    ]);
  });
});

describe('apply and check against a stateful server', () => {
  test('a fresh repo: check reports every gap, apply fixes them, check is in sync', async () => {
    const server = new FakeServer();
    const before = await runOn(server, 'check');
    expect(before.code).toBe(EXIT.drift);
    expect(before.out).toEqual([
      'drift: repo settings: allow_merge_commit should be false',
      'drift: repo settings: allow_rebase_merge should be false',
      'drift: repo settings: delete_branch_on_merge should be true',
      'drift: fork PR approval: approval_policy should be all_external_contributors',
      'drift: main: missing',
      'drift: release-tags-create: missing',
      'drift: release-tags-immutable: missing',
    ]);
    expect(server.writes()).toEqual([]);

    expect((await runOn(server, 'apply')).code).toBe(EXIT.ok);
    expect(await runOn(server, 'check')).toEqual({
      code: EXIT.ok,
      out: ['merge settings and rulesets in sync'],
      err: [],
    });
  });

  test('a second apply writes nothing', async () => {
    const server = new FakeServer();
    await runOn(server, 'apply');
    const writesAfterFirst = server.writes().length;
    expect((await runOn(server, 'apply')).code).toBe(EXIT.ok);
    expect(server.writes().length).toBe(writesAfterFirst);
  });

  test('a weakened ruleset is reported and restored', async () => {
    const server = new FakeServer();
    await runOn(server, 'apply');
    server.weaken('main', (stored) => {
      stored.bypass_actors = [
        { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
      ];
    });
    const drifted = await runOn(server, 'check');
    expect(drifted.code).toBe(EXIT.drift);
    expect(drifted.out).toEqual(['drift: main: bypass_actors differs']);

    expect((await runOn(server, 'apply')).code).toBe(EXIT.ok);
    expect(server.writes().at(-1)?.[0]).toBe('PUT');
    expect((await runOn(server, 'check')).code).toBe(EXIT.ok);
  });

  test('a failed write exits 2 and says why on stderr', async () => {
    const server = new FakeServer({
      failRulesetWrites: true,
      settings: SETTINGS_IN_SYNC,
    });
    const result = await runOn(server, 'apply');
    expect(result.code).toBe(EXIT.error);
    expect(result.err).toEqual([
      'writing ruleset main failed: HTTP 422 Validation Failed',
    ]);
  });

  test('a failed detail read in --check exits 2', async () => {
    const server = new FakeServer();
    await runOn(server, 'apply');
    server.failDetailReads = true;
    const result = await runOn(server, 'check');
    expect(result.code).toBe(EXIT.error);
    expect(result.err).toEqual([
      'reading ruleset main failed: HTTP 500 Server Error',
    ]);
  });

  test('gh failing before any HTTP answer exits 2 with its message', async () => {
    const api: Api = async () => ({
      status: 0,
      body: undefined,
      error: 'gh exited 4: not logged in',
    });
    const err: string[] = [];
    const io = {
      log: () => undefined,
      error: (line: string) => err.push(line),
    };
    expect(await run('check', REPO, api, io)).toBe(EXIT.error);
    expect(err).toEqual([
      'reading repo settings failed: HTTP 0 gh exited 4: not logged in',
    ]);
  });
});

describe('findDrift', () => {
  const main = rulesetNamed('main');

  test('ignores server defaults the payload leaves out', () => {
    expect(findDrift(main, asServerAnswer(main, 1))).toEqual([]);
  });

  test('reports a weakened review rule, an extra and a missing rule', () => {
    const answer = asServerAnswer(main, 1);
    const rules = answer.rules as Record<string, unknown>[];
    const kept = rules.filter((rule) => rule.type !== 'deletion');
    for (const rule of kept) {
      if (rule.type === 'pull_request') {
        rule.parameters = {
          ...(rule.parameters as object),
          required_approving_review_count: 1,
        };
      }
    }
    answer.rules = [...kept, { type: 'required_linear_history' }];
    expect(findDrift(main, answer).sort()).toEqual([
      'main: extra rule required_linear_history',
      'main: rule deletion missing',
      'main: rule pull_request parameters differ',
    ]);
  });

  test('a main ruleset without the trust-gate check is drift', () => {
    const answer = asServerAnswer(main, 1);
    const rules = answer.rules as Record<string, unknown>[];
    for (const rule of rules) {
      if (rule.type === 'required_status_checks') {
        rule.parameters = {
          strict_required_status_checks_policy: false,
          required_status_checks: [
            { context: STATUS_CHECK, integration_id: 15_368 },
          ],
        };
      }
    }
    expect(findDrift(main, answer)).toEqual([
      'main: rule required_status_checks parameters differ',
    ]);
  });

  test('an unreadable answer is drift', () => {
    expect(findDrift(main, 'oops')).toEqual(['main: unreadable answer']);
  });
});

describe('parsing', () => {
  test('gh output without an HTTP answer has status 0 and no body', () => {
    expect(parseGhOutput('')).toEqual({ status: 0, body: undefined });
  });

  test('arguments: apply is the default and a subcommand, modes do not mix', () => {
    expect(parseArgs([])).toEqual({ mode: 'apply', repo: undefined });
    expect(parseArgs(['apply', '--repo', 'a/b'])).toEqual({
      mode: 'apply',
      repo: 'a/b',
    });
    expect(parseArgs(['--check'])).toEqual({ mode: 'check', repo: undefined });
    expect(parseArgs(['apply', '--check'])).toBeUndefined();
    expect(parseArgs(['--repo'])).toBeUndefined();
    expect(parseArgs(['--force'])).toBeUndefined();
  });

  test('repository names', () => {
    for (const good of [
      'Nielshen/loopfactory-agents',
      'a-b/c.d_e',
      'a/.github',
    ]) {
      expect(isRepoName(good)).toBe(true);
    }
    for (const bad of ['a/.', 'a/..', 'a/b/c', '../x', 'a', 'a/b?x=1', '']) {
      expect(isRepoName(bad)).toBe(false);
    }
  });
});

const SETTINGS_IN_SYNC = {
  allow_auto_merge: false,
  allow_merge_commit: false,
  allow_rebase_merge: false,
  allow_squash_merge: true,
  delete_branch_on_merge: true,
};

async function runOn(
  server: FakeServer,
  mode: Mode,
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(mode, REPO, server.api, {
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  return { code, out, err };
}

function rulesetNamed(name: string): Ruleset {
  const found = buildRulesets().find((ruleset) => ruleset.name === name);
  if (found === undefined) throw new Error(`no ruleset ${name}`);
  return found;
}

function parametersOf(
  ruleset: Ruleset,
  type: string,
): Record<string, unknown> | undefined {
  return ruleset.rules.find((rule) => rule.type === type)?.parameters;
}

function messageOf(response: ApiResponse): string {
  const body = response.body as { message?: string } | undefined;
  return body?.message ?? '';
}

/**
 * The shape of `GET /repos/{owner}/{repo}/rulesets/{id}` from the REST docs:
 * the payload plus server fields and default parameters. Constructed, not
 * recorded: the private repo refuses every ruleset call.
 */
function asServerAnswer(ruleset: Ruleset, id: number): Record<string, unknown> {
  const copy = structuredClone(ruleset);
  return {
    id,
    source_type: 'Repository',
    source: REPO,
    current_user_can_bypass: 'never',
    node_id: `RRS_${id}`,
    created_at: '2026-12-02T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
    ...copy,
    rules: copy.rules.map((rule) =>
      rule.type === 'pull_request'
        ? {
            ...rule,
            parameters: {
              ...rule.parameters,
              required_reviewers: [],
              automatic_copilot_code_review_enabled: false,
            },
          }
        : rule,
    ),
  };
}

/** An in-memory GitHub that stores what POST, PUT and PATCH send. */
class FakeServer {
  readonly rulesets = new Map<number, Record<string, unknown>>();
  readonly calls: [Method, string][] = [];
  settings: Record<string, unknown>;
  forkApproval: object = FORK_APPROVAL_DEFAULT;
  failDetailReads = false;
  private nextId = 1;
  private readonly options: FakeServerOptions;

  constructor(options: FakeServerOptions = {}) {
    this.options = options;
    this.settings = { ...(options.settings ?? GITHUB_DEFAULTS) };
  }

  readonly api: Api = async (method, path, body) => {
    this.calls.push([method, path]);
    return this.answer(method, path, body);
  };

  writes(): [Method, string][] {
    return this.calls.filter(([method]) => method !== 'GET');
  }

  weaken(
    name: string,
    change: (stored: Record<string, unknown>) => void,
  ): void {
    const stored = [...this.rulesets.values()].find(
      (entry) => entry.name === name,
    );
    if (stored === undefined) throw new Error(`no stored ruleset ${name}`);
    change(stored);
  }

  private answer(
    method: Method,
    path: string,
    body: object | undefined,
  ): ApiResponse {
    if (path === `repos/${REPO}`) {
      if (method === 'PATCH') this.settings = { ...this.settings, ...body };
      return { status: 200, body: { full_name: REPO, ...this.settings } };
    }
    if (
      path === `repos/${REPO}/actions/permissions/fork-pr-contributor-approval`
    ) {
      if (this.options.refuseRulesets === true) return PRIVATE_REFUSAL;
      if (method === 'PUT') {
        this.forkApproval = body ?? {};
        return { status: 204, body: undefined };
      }
      return { status: 200, body: this.forkApproval };
    }
    if (this.options.refuseRulesets === true) return PLAN_REFUSAL;
    if (path === `repos/${REPO}/rulesets?per_page=100`) {
      return { status: 200, body: [...this.rulesets.values()] };
    }
    const id = /\/rulesets\/(\d+)$/.exec(path)?.[1];
    if (method === 'GET') {
      if (this.failDetailReads)
        return { status: 500, body: { message: 'Server Error' } };
      const stored =
        id === undefined ? undefined : this.rulesets.get(Number(id));
      return stored === undefined
        ? { status: 404, body: {} }
        : { status: 200, body: stored };
    }
    if (this.options.refuseRulesetWrites === true) return PLAN_REFUSAL;
    if (this.options.failRulesetWrites === true) {
      return { status: 422, body: { message: 'Validation Failed' } };
    }
    const newId = id === undefined ? this.nextId++ : Number(id);
    const stored = asServerAnswer(body as Ruleset, newId);
    this.rulesets.set(newId, stored);
    return { status: method === 'POST' ? 201 : 200, body: stored };
  }
}

interface FakeServerOptions {
  settings?: Record<string, unknown>;
  refuseRulesets?: boolean;
  refuseRulesetWrites?: boolean;
  failRulesetWrites?: boolean;
}
