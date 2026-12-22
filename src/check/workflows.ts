/**
 * Workflow rule (docs/plan/security.md, section 14): no trigger that runs with secrets and a
 * write token on behalf of a fork (`pull_request_target`, `workflow_run`), except
 * a gate workflow (section 14.1, `trust-gate`) that cannot touch the PR's code;
 * a
 * top-level `permissions` block that grants only `read` or `none`; job
 * permissions that write only to the scopes a release or the Pages deploy needs; and every
 * action or reusable workflow pinned to a full commit SHA, in workflows and
 * in composite actions (a local `./` path and a `docker://` image by digest
 * pass).
 *
 * Forgejo's folders are read too: it takes its workflows from the first of
 * `.forgejo/`, `.gitea/` and `.github/` that exists, with every subfolder.
 * It does not support `permissions`, so its files need no such block.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'workflows';
const GITHUB_DIR = '.github';
/** The folders only Forgejo reads; each holds `workflows/` and `actions/`, as `.github/` does. */
const FORGEJO_DIRS = ['.forgejo', '.gitea'];
const FORGEJO_FILE = /^\.(?:forgejo|gitea)\//;
const UNSAFE_TRIGGERS = ['pull_request_target', 'workflow_run'];
const GATE_TRIGGER = 'pull_request_target';
/** A gate's `run` line: an `echo` of fixed words or an `exit`, nothing the shell expands or chains. */
const PLAIN_STEP = /^(?:echo(?: [\w .,:'()/-]*)?|exit [01])$/;
/** Job keys that could bring in code or credentials; a gate has none of them. */
const GATE_FORBIDDEN_JOB_KEYS = [
  'uses',
  'container',
  'services',
  'secrets',
  'env',
  'defaults',
];
/** Job keys a gate sets only to fixed text: an expression could let the PR pick them. */
const GATE_FIXED_JOB_KEYS = [
  'name',
  'environment',
  'runs-on',
  'timeout-minutes',
];
const GATE_FORBIDDEN_STEP_KEYS = [
  'uses',
  'shell',
  'working-directory',
  'env',
  'with',
];
/** Scopes a job may write to: releases, tags, their attestations, the published package and the Pages site. */
const JOB_WRITE_SCOPES = new Set([
  'attestations',
  'contents',
  'id-token',
  'packages',
  'pages',
]);
const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;
const PINNED_IMAGE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

export async function checkWorkflows(root: string): Promise<RuleResult> {
  const findings = await Promise.all(
    [GITHUB_DIR, ...FORGEJO_DIRS].map(async (dir) => dirFindings(root, dir)),
  );
  return { rule: RULE, findings: findings.flat(), notices: [] };
}

/** The findings of one host folder's `workflows/` and `actions/`. */
async function dirFindings(root: string, dir: string): Promise<Finding[]> {
  const workflowDir = `${dir}/workflows`;
  const actionDir = `${dir}/actions`;
  const workflows = await yamlFiles(
    join(root, workflowDir),
    dir !== GITHUB_DIR,
  );
  const actions = await yamlFiles(join(root, actionDir), true);
  const findings = await Promise.all([
    ...workflows.map(async (name) => {
      const path = `${workflowDir}/${name}`;
      return checkWorkflow(path, await Bun.file(join(root, path)).text());
    }),
    ...actions
      .filter((name) => /(?:^|\/)action\.ya?ml$/.test(name))
      .map(async (name) => {
        const path = `${actionDir}/${name}`;
        return checkAction(path, await Bun.file(join(root, path)).text());
      }),
  ]);
  return findings.flat();
}

export function checkWorkflow(file: string, text: string): Finding[] {
  const parsed = parseYaml(file, text);
  if (!isRecord(parsed)) return parsed;
  const lines = text.split('\n');
  if (isGate(parsed)) return gateFindings(file, parsed, lines);
  return [
    ...triggerFindings(file, parsed, lines),
    ...(FORGEJO_FILE.test(file) ? [] : permissionFindings(file, parsed, lines)),
    ...pinFindings(file, workflowUses(parsed), lines),
  ];
}

/** A composite action: its steps' `uses:` must be pinned too. */
export function checkAction(file: string, text: string): Finding[] {
  const parsed = parseYaml(file, text);
  if (!isRecord(parsed)) return parsed;
  const runs = parsed.runs;
  const steps = isRecord(runs) && Array.isArray(runs.steps) ? runs.steps : [];
  return pinFindings(file, stepUses(steps), text.split('\n'));
}

/** The parsed mapping, or the finding that it is none. */
function parseYaml(
  file: string,
  text: string,
): Record<string, unknown> | Finding[] {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [{ file, message: `not valid YAML: ${reason}` }];
  }
  return isRecord(parsed)
    ? parsed
    : [{ file, message: 'the top level is not a mapping' }];
}

function triggerFindings(
  file: string,
  workflow: Record<string, unknown>,
  lines: string[],
): Finding[] {
  const triggers = triggersOf(workflow.on);
  return UNSAFE_TRIGGERS.filter((trigger) => triggers.includes(trigger)).map(
    (trigger) => ({
      file,
      ...lineOf(lines, trigger),
      message: `${trigger} runs with secrets and a write token on behalf of a fork; use pull_request`,
    }),
  );
}

/** A workflow whose only trigger is `pull_request_target`. */
function isGate(workflow: Record<string, unknown>): boolean {
  const triggers = triggersOf(workflow.on);
  return triggers.length === 1 && triggers[0] === GATE_TRIGGER;
}

/**
 * The one allowed `pull_request_target` use: a gate that only decides from
 * the event which environment its job waits in. It runs from the base
 * branch, so the rules hold for the code that runs: no permission at all
 * (top level and every job `{}`), no action or reusable workflow (so no
 * checkout of the PR's code), its job name, environment, runner and timeout
 * fixed (an expression could let the PR pick an unprotected environment),
 * no container, service, secret, default or
 * env and no `$` in a step (no injection, no fetching the head), and each
 * step only an `echo` of fixed text or an `exit`.
 */
function gateFindings(
  file: string,
  workflow: Record<string, unknown>,
  lines: string[],
): Finding[] {
  const findings: Finding[] = [];
  const add = (search: string, problem: string): void => {
    findings.push({
      file,
      ...lineOf(lines, search),
      message: `${GATE_TRIGGER} is allowed only for a gate that cannot reach the PR's code: ${problem}`,
    });
  };
  if (!isEmptyGrant(workflow.permissions))
    add('permissions', 'set the top-level `permissions: {}`');
  if (/\$\{\{[^}]*\bsecrets\b/.test(lines.join('\n')))
    add('secrets.', 'it must not reference secrets');
  for (const key of ['env', 'defaults'])
    if (workflow[key] !== undefined) add(`${key}:`, `no top-level ${key}`);
  const jobs = isRecord(workflow.jobs) ? workflow.jobs : {};
  for (const [name, job] of Object.entries(jobs)) {
    if (!isRecord(job)) continue;
    if (job.permissions !== undefined && !isEmptyGrant(job.permissions))
      add(`${name}:`, `job ${name}: permissions must be {}`);
    for (const key of GATE_FORBIDDEN_JOB_KEYS)
      if (job[key] !== undefined) add(`${key}:`, `job ${name}: no ${key}`);
    for (const key of GATE_FIXED_JOB_KEYS)
      if (job[key] !== undefined && !isFixed(job[key]))
        add(`${key}:`, `job ${name}: ${key} must be fixed text, no expression`);
    const steps = Array.isArray(job.steps) ? job.steps : [];
    for (const step of steps) {
      if (!isRecord(step)) continue;
      for (const key of GATE_FORBIDDEN_STEP_KEYS)
        if (step[key] !== undefined)
          add(`${key}:`, `job ${name}: a step with ${key}`);
      const run = typeof step.run === 'string' ? step.run : '';
      for (const line of run.split('\n').map((text) => text.trim()))
        if (line !== '' && !PLAIN_STEP.test(line))
          add(
            line,
            `job ${name}: a step may only echo fixed text or exit, not \`${line}\``,
          );
    }
  }
  return findings;
}

/** A string or number without `${{`, or a list of them. */
function isFixed(value: unknown): boolean {
  if (Array.isArray(value)) return value.every((item) => isFixed(item));
  if (typeof value === 'number') return true;
  return typeof value === 'string' && !value.includes('${{');
}

function isEmptyGrant(permissions: unknown): boolean {
  return isRecord(permissions) && Object.keys(permissions).length === 0;
}

export function triggersOf(on: unknown): unknown[] {
  return typeof on === 'string'
    ? [on]
    : Array.isArray(on)
      ? on
      : isRecord(on)
        ? Object.keys(on)
        : [];
}

function permissionFindings(
  file: string,
  workflow: Record<string, unknown>,
  lines: string[],
): Finding[] {
  const findings: Finding[] = [];
  const top = workflow.permissions;
  if (top === undefined) {
    findings.push({
      file,
      message:
        'no top-level permissions block; set `permissions: contents: read`',
    });
  } else {
    for (const problem of grantProblems(top, new Set())) {
      findings.push({
        file,
        ...lineOf(lines, problem.search),
        message: `top-level ${problem.message}`,
      });
    }
  }
  const jobs = isRecord(workflow.jobs) ? workflow.jobs : {};
  for (const [name, job] of Object.entries(jobs)) {
    if (!isRecord(job) || job.permissions === undefined) continue;
    for (const problem of grantProblems(job.permissions, JOB_WRITE_SCOPES)) {
      findings.push({
        file,
        ...lineOf(lines, problem.search),
        message: `job ${name}: ${problem.message}`,
      });
    }
  }
  return findings;
}

/** What a `permissions` value grants beyond `read`/`none` and the allowed write scopes. */
function grantProblems(
  permissions: unknown,
  writable: ReadonlySet<string>,
): Problem[] {
  if (
    permissions === 'read-all' ||
    (isRecord(permissions) && Object.keys(permissions).length === 0)
  )
    return [];
  if (typeof permissions === 'string') {
    return [
      {
        search: permissions,
        message: `permissions: ${permissions}; grant only what the job needs`,
      },
    ];
  }
  if (!isRecord(permissions))
    return [{ search: 'permissions', message: 'permissions is not a mapping' }];
  return Object.entries(permissions)
    .filter(
      ([scope, level]) =>
        level !== 'read' &&
        level !== 'none' &&
        !(level === 'write' && writable.has(scope)),
    )
    .map(([scope, level]) => ({
      search: `${scope}:`,
      message: `permissions ${scope}: ${String(level)}; only read or none${writable.size === 0 ? ' here' : ''}`,
    }));
}

function pinFindings(
  file: string,
  uses: readonly string[],
  lines: string[],
): Finding[] {
  return uses
    .filter(
      (entry) =>
        !entry.startsWith('./') &&
        !PINNED.test(entry) &&
        !PINNED_IMAGE.test(entry),
    )
    .map((entry) => ({
      file,
      ...lineOf(lines, entry),
      message: `${entry} is not pinned to a full commit SHA`,
    }));
}

/** Every `uses:` value of the jobs and their steps. */
function workflowUses(workflow: Record<string, unknown>): string[] {
  const jobs = workflow.jobs;
  if (!isRecord(jobs)) return [];
  return Object.values(jobs).flatMap((job) => {
    if (!isRecord(job)) return [];
    const own = typeof job.uses === 'string' ? [job.uses] : [];
    return [...own, ...stepUses(Array.isArray(job.steps) ? job.steps : [])];
  });
}

function stepUses(steps: readonly unknown[]): string[] {
  return steps.flatMap((step) =>
    isRecord(step) && typeof step.uses === 'string' ? [step.uses] : [],
  );
}

/** `{ line }` with the 1-based line of the first line that contains `text`, or nothing. */
function lineOf(lines: string[], text: string): { line?: number } {
  const index = lines.findIndex((line) => line.includes(text));
  return index === -1 ? {} : { line: index + 1 };
}

/** The `.yml` and `.yaml` files of `dir`, relative to it; with `deep`, in its subdirectories too. */
export async function yamlFiles(dir: string, deep: boolean): Promise<string[]> {
  try {
    const names = await readdir(dir, { recursive: deep });
    return names
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .toSorted();
  } catch {
    return [];
  }
}

interface Problem {
  readonly search: string;
  readonly message: string;
}
