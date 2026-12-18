import { describe, expect, test } from 'bun:test';
import { isRecord } from './shared.ts';
import { checkAction, checkWorkflow } from './workflows.ts';

const FIXTURES = new URL('fixtures/workflows/', import.meta.url);

async function findings(name: string): Promise<string[]> {
  const text = await Bun.file(new URL(name, FIXTURES)).text();
  return checkWorkflow(name, text).map((finding) => finding.message);
}

describe('checkWorkflow', () => {
  test('passes a workflow with pinned actions and a read-only token', async () => {
    expect(await findings('pinned.yml')).toEqual([]);
  });

  test('fails on pull_request_target', async () => {
    const messages = await findings('pull-request-target.yml');
    expect(messages).toHaveLength(1);
    expect(messages.join('\n')).toContain('pull_request_target');
  });

  test('fails on every action not pinned to a commit SHA', async () => {
    const messages = await findings('unpinned.yml');
    expect(messages).toHaveLength(3);
    expect(messages.join('\n')).toContain('actions/checkout@v4');
    expect(messages.join('\n')).toContain('oven-sh/setup-bun@main');
    expect(messages.join('\n')).toContain(
      'some-owner/repo/.github/workflows/x.yml@v1',
    );
  });

  test('fails without top-level permissions', async () => {
    const messages = await findings('no-permissions.yml');
    expect(messages).toHaveLength(1);
    expect(messages.join('\n')).toContain('permissions');
  });

  test('fails on write-all and on pull_request_target in a list', async () => {
    expect(await findings('write-all.yml')).toHaveLength(2);
  });

  test('fails on a file that is not YAML', () => {
    expect(checkWorkflow('broken.yml', 'on: [unclosed')).toHaveLength(1);
  });

  test('reports the line of a finding', () => {
    const text =
      'on: pull_request\npermissions: {}\njobs:\n  a:\n    steps:\n      - uses: a/b@v1\n';
    const found = checkWorkflow('x.yml', text);
    expect(found.map((finding) => [finding.file, finding.line])).toEqual([
      ['x.yml', 6],
    ]);
    expect(found[0]?.message).toContain('a/b@v1');
  });
  test('fails on workflow_run', async () => {
    const messages = await findings('workflow-run.yml');
    expect(messages).toHaveLength(1);
    expect(messages.join('\n')).toContain('workflow_run');
  });

  test('fails on write-all in a job', async () => {
    const messages = await findings('job-write-all.yml');
    expect(messages).toHaveLength(1);
    expect(messages.join('\n')).toContain('job check: permissions: write-all');
  });

  test('fails on every write grant at the top level', async () => {
    const messages = await findings('top-level-writes.yml');
    expect(messages).toHaveLength(2);
    expect(messages.join('\n')).toContain('contents: write');
    expect(messages.join('\n')).toContain('id-token: write');
  });

  test("the repo's pages workflow passes: pages and id-token write only in its deploy job", async () => {
    const path = '.github/workflows/pages.yml';
    const text = await Bun.file(
      new URL(`../../${path}`, import.meta.url),
    ).text();
    expect(checkWorkflow(path, text)).toEqual([]);
  });

  test('fails on pages: write at the top level', () => {
    const text = [
      'on: push',
      'permissions:',
      '  pages: write',
      'jobs:',
      '  deploy:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '      - run: echo hi',
    ].join('\n');
    const messages = checkWorkflow('top-pages.yml', text).map(
      (finding) => finding.message,
    );
    expect(messages).toEqual([
      'top-level permissions pages: write; only read or none here',
    ]);
  });

  test('lets a job write only to the release scopes', async () => {
    const messages = await findings('release-job.yml');
    expect(messages).toHaveLength(1);
    expect(messages.join('\n')).toContain(
      'job other: permissions pull-requests: write',
    );
  });
});

describe('the pull_request_target gate', () => {
  const ROOT = new URL('../../', import.meta.url);

  test("the repo's trust-gate workflow passes: no checkout, no permission, only echo", async () => {
    const path = '.github/workflows/trust-gate.yml';
    const text = await Bun.file(new URL(path, ROOT)).text();
    expect(checkWorkflow(path, text)).toEqual([]);
  });

  // The gate decides by the actor, who on `edited` is the editor and on
  // `reopened` the one who reopened, not the pusher: an owner's run would turn
  // `trust-gate` green while the run of an untrusted push still waits (review
  // of PR #40).
  test('trust-gate never runs on an edit or a reopen, so the actor is the pusher', async () => {
    const path = '.github/workflows/trust-gate.yml';
    const parsed: unknown = Bun.YAML.parse(
      await Bun.file(new URL(path, ROOT)).text(),
    );
    const on = isRecord(parsed) ? parsed.on : undefined;
    const target = isRecord(on) ? on.pull_request_target : undefined;
    expect(isRecord(target) ? target.types : undefined).toEqual([
      'opened',
      'synchronize',
    ]);
  });

  test("a gate that checks out, runs or reaches the PR's code fails on each escape", async () => {
    const messages = await findings('gate-escapes.yml');
    const text = messages.join('\n');
    for (const escape of [
      'set the top-level `permissions: {}`',
      'it must not reference secrets',
      'no top-level env',
      'job gate: permissions must be {}',
      'job gate: a step with uses',
      'job gate: a step with with',
      'not `bun install`',
      'not `echo ${{ github.event.pull_request.title }}`',
      'not `git fetch origin "$HEAD" && ./run.sh`',
    ])
      expect(text).toContain(escape);
    expect(messages).toHaveLength(9);
    expect(
      messages.every((message) => message.startsWith('pull_request_target')),
    ).toBe(true);
  });

  test('a gate may only echo fixed text or exit', () => {
    const gate = (run: string): string[] =>
      checkWorkflow(
        'g.yml',
        `on: pull_request_target\npermissions: {}\njobs:\n  g:\n    permissions: {}\n    runs-on: ubuntu-24.04\n    steps:\n      - run: ${run}\n`,
      ).map((finding) => finding.message);
    expect(gate('echo The owner approved it.')).toEqual([]);
    expect(gate('exit 1')).toEqual([]);
    for (const run of [
      'echo $GITHUB_EVENT_PATH',
      'echo `id`',
      'echo a; curl x',
      'echo a | sh',
      'cat "$GITHUB_EVENT_PATH"',
      'exit 1 || true',
    ])
      expect(gate(JSON.stringify(run))).toHaveLength(1);
  });

  test('a gate job picks its name, environment, runner and timeout only as fixed text', () => {
    const job = (lines: string): string[] =>
      checkWorkflow(
        'g.yml',
        `on: pull_request_target\npermissions: {}\njobs:\n  g:\n    permissions: {}\n${lines}    steps:\n      - run: echo hi\n`,
      ).map((finding) => finding.message);
    expect(
      job(
        '    name: trust-gate\n    environment: foreign-pr\n    runs-on: [ubuntu-24.04]\n    timeout-minutes: 5\n',
      ),
    ).toEqual([]);
    for (const [key, value] of [
      ['environment', '${{ github.event.pull_request.head.ref }}'],
      ['runs-on', '${{ github.event.pull_request.title }}'],
      ['timeout-minutes', '${{ fromJSON(github.event.pull_request.body) }}'],
      ['name', '${{ github.event.pull_request.title }}'],
    ]) {
      const messages = job(`    ${key}: ${JSON.stringify(value)}\n`);
      expect(messages).toEqual([
        `pull_request_target is allowed only for a gate that cannot reach the PR's code: job g: ${key} must be fixed text, no expression`,
      ]);
    }
    expect(
      job('    environment:\n      name: ${{ github.head_ref }}\n'),
    ).toHaveLength(1);
  });

  test('pull_request_target next to another trigger is no gate and still fails', () => {
    const messages = checkWorkflow(
      'g.yml',
      'on: [pull_request, pull_request_target]\npermissions: {}\njobs:\n  g:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo hi\n',
    ).map((finding) => finding.message);
    expect(messages).toEqual([
      'pull_request_target runs with secrets and a write token on behalf of a fork; use pull_request',
    ]);
  });
});

describe('checkAction', () => {
  test('fails on an unpinned step of a composite action', async () => {
    const text = await Bun.file(
      new URL('action-composite.yml', FIXTURES),
    ).text();
    const messages = checkAction('action.yml', text).map(
      (finding) => finding.message,
    );
    expect(messages).toEqual([
      'actions/cache@v4 is not pinned to a full commit SHA',
    ]);
  });
});

describe('the CI runs on ready pull requests only', () => {
  const ROOT = new URL('../../', import.meta.url);
  const TYPES = [
    'opened',
    'synchronize',
    'reopened',
    'ready_for_review',
    'edited',
  ];

  async function workflow(path: string): Promise<Record<string, unknown>> {
    const text = await Bun.file(new URL(path, ROOT)).text();
    const parsed: unknown = Bun.YAML.parse(
      text.replaceAll(/\{\{\w+\}\}/g, 'placeholder'),
    );
    if (!isRecord(parsed)) throw new Error(`${path} is no mapping`);
    return parsed;
  }

  function pullRequestTypes(parsed: Record<string, unknown>): unknown {
    const on = parsed.on;
    const pullRequest = isRecord(on) ? on.pull_request : undefined;
    return isRecord(pullRequest) ? pullRequest.types : undefined;
  }

  test.each([
    '.github/workflows/ci.yml',
    'shapes/base/.github/workflows/check.yml',
  ])(
    '%s runs again when a draft is marked ready and when the title changes',
    async (path) => {
      expect(pullRequestTypes(await workflow(path))).toEqual(TYPES);
    },
  );

  test('the reusable check skips a draft: every job, or a job that needs the plan', async () => {
    const jobs = (await workflow('.github/workflows/check.yml')).jobs;
    if (!isRecord(jobs)) throw new Error('no jobs');
    const notDraft =
      "github.event_name != 'pull_request' || !github.event.pull_request.draft";
    const job = (name: string): Record<string, unknown> => {
      const found = jobs[name];
      if (!isRecord(found)) throw new Error(`no job ${name}`);
      return found;
    };
    for (const name of ['plan', 'rules', 'static'])
      expect(job(name).if).toBe(notDraft);
    // The tests jobs need the plan, which a draft skips.
    expect(job('tests').needs).toBe('plan');
    // The result waits for every part, and says nothing on a draft.
    expect(job('check').if).toBe(`\${{ !cancelled() && (${notDraft}) }}`);
    expect(job('check').needs).toEqual(['plan', 'rules', 'static', 'tests']);
  });
});

// The newest run of a commit decides its required check, and a cancelled
// newest run blocks the merge (PR #36). A push run and an edit or ready run of
// the same commit must therefore sit in different concurrency lanes, while a
// push still cancels the run of the commit it replaces.
describe('the CI concurrency lanes', () => {
  const ROOT = new URL('../../', import.meta.url);
  const LANE =
    "${{ contains(fromJSON('[\"edited\",\"ready_for_review\"]'), github.event.action) && format('-{0}', github.event.action) || '' }}";

  async function concurrencyOf(path: string): Promise<Record<string, unknown>> {
    const text = await Bun.file(new URL(path, ROOT)).text();
    const parsed: unknown = Bun.YAML.parse(
      text.replaceAll(/\{\{\w+\}\}/g, 'placeholder'),
    );
    const concurrency = isRecord(parsed) ? parsed.concurrency : undefined;
    if (!isRecord(concurrency)) throw new Error(`${path}: no concurrency`);
    return concurrency;
  }

  test.each([
    [
      '.github/workflows/ci.yml',
      'ci',
      "${{ github.event_name == 'pull_request' }}",
    ],
    ['shapes/base/.github/workflows/check.yml', 'check', true],
  ])(
    '%s gives edits and ready runs their own lane and cancels older pushes',
    async (path, prefix, cancel) => {
      expect(await concurrencyOf(path)).toEqual({
        group: `${prefix}-\${{ github.event.pull_request.number || github.ref }}${LANE}`,
        'cancel-in-progress': cancel,
      });
    },
  );

  test('trust-gate has one lane per PR, and a push cancels the older run', async () => {
    expect(await concurrencyOf('.github/workflows/trust-gate.yml')).toEqual({
      group: 'trust-gate-${{ github.event.pull_request.number }}',
      'cancel-in-progress': true,
    });
  });
});
