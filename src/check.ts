/**
 * `loopfactory check` (docs/plan/layout.md, section 3): every rule, then the repo's lint,
 * format, type check and tests. Each rule is pure code with the same result
 * locally and in CI; tools run side by side and each exit code is reported.
 *
 *   loopfactory check [--fix] [--pr-title <title>] [--changed [--base <ref>]]
 *   loopfactory check --staged-secrets      the pre-commit scan, nothing else
 *   loopfactory check --baseline [--prune]  record the lint baseline (docs/plan/coding-standards.md, 4.3)
 *
 * With `--changed`, lint, format, types and tests run only for what the
 * branch changed (`src/affected.ts`); the rules still run in full.
 *
 * With a `lint-baseline.json`, lint and knip findings are compared with the
 * recorded counts instead of failing on any finding.
 *
 * Exit codes: 0 green; 1 a rule or tool failed; 2 usage error.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runChangedTools } from './affected.ts';
import {
  BASELINE_FILE,
  checkBaseline,
  readBaseline,
  updateBaseline,
} from './check/baseline.ts';
import type { Baseline } from './check/baseline.ts';
import { branchName, checkBranch, pinnedBranch } from './check/branch.ts';
import { checkCausedBy } from './check/caused-by.ts';
import { checkContextBudget } from './check/context-budget.ts';
import { checkDocs } from './check/docs.ts';
import { checkFixedTests } from './check/fixed-tests.ts';
import { checkFrozen } from './check/frozen.ts';
import { checkKnip } from './check/knip.ts';
import { checkLoosened } from './check/loosened.ts';
import { checkPins } from './check/pins.ts';
import { checkPrBody } from './check/pr-body.ts';
import { checkPrTitle, prTitle } from './check/pr-title.ts';
import { checkPrivate, privateNames } from './check/private.ts';
import { checkPromptTdd } from './check/prompt-tdd.ts';
import { checkSecrets } from './check/secrets.ts';
import { exec, toolBin, tsgolintPath } from './check/shared.ts';
import type { RuleResult } from './check/shared.ts';
import { checkStubs } from './check/stubs.ts';
import { testFailures } from './check/test-output.ts';
import { checkWorkflows } from './check/workflows.ts';
import { readHarnessConfig } from './harness-config.ts';
import type { HarnessConfig } from './harness-config.ts';

const USAGE =
  'usage: loopfactory check [--fix] [--pr-title <title>] [--changed [--base <ref>]] | --staged-secrets | --baseline [--prune]';
const MAX_TOOL_OUTPUT_LINES = 60;

export async function check(
  args: readonly string[],
  io: Io,
  env: Env = process.env,
): Promise<number> {
  const options = parseCheckArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const root = process.cwd();
  if (options.stagedSecrets) {
    const result = await checkSecrets(root, 'staged', env);
    report([result], [], io);
    return result.findings.length === 0 ? 0 : 1;
  }
  if (options.baseline) {
    const baseline = await updateBaseline(root, options.prune, env);
    const total = Object.values(baseline.files)
      .flatMap((rules) => Object.values(rules))
      .reduce((sum, count) => sum + count, 0);
    io.log(`${BASELINE_FILE}: ${total} findings recorded`);
    return 0;
  }
  if (options.fix) await fix(root);
  const baseline = await readBaseline(root);
  const config = await readHarnessConfig(root);
  const [rules, tools] = await Promise.all([
    runRules(root, options, env, baseline, config),
    options.changed
      ? runChangedTools(root, {
          base: options.base,
          env,
          projects: config.projects,
          lint: baseline === undefined,
          hasTsconfig: (dir) => existsSync(join(root, dir, 'tsconfig.json')),
        })
      : runTools(root, env, baseline === undefined),
  ]);
  return report(rules, tools, io);
}

export function parseCheckArgs(
  args: readonly string[],
): CheckOptions | undefined {
  const options: {
    fix: boolean;
    stagedSecrets: boolean;
    baseline: boolean;
    prune: boolean;
    changed: boolean;
    prTitle?: string;
    base?: string;
  } = {
    fix: false,
    stagedSecrets: false,
    baseline: false,
    prune: false,
    changed: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--fix') options.fix = true;
    else if (arg === '--staged-secrets') options.stagedSecrets = true;
    else if (arg === '--baseline') options.baseline = true;
    else if (arg === '--prune') options.prune = true;
    else if (arg === '--changed') options.changed = true;
    else if (
      arg === '--base' &&
      index + 1 < args.length &&
      !(args[index + 1] ?? '-').startsWith('-')
    ) {
      options.base = args[index + 1] ?? '';
      index += 1;
    } else if (arg === '--pr-title' && index + 1 < args.length) {
      options.prTitle = args[index + 1] ?? '';
      index += 1;
    } else return undefined;
  }
  if (options.stagedSecrets && (options.fix || options.prTitle !== undefined))
    return undefined;
  if (options.prune && !options.baseline) return undefined;
  if (options.base !== undefined && !options.changed) return undefined;
  if (options.changed && (options.stagedSecrets || options.baseline))
    return undefined;
  if (options.baseline && (options.fix || options.stagedSecrets))
    return undefined;
  return options;
}

async function runRules(
  root: string,
  options: CheckOptions,
  env: Env,
  baseline: Baseline | undefined,
  config: HarnessConfig,
): Promise<RuleResult[]> {
  const title = prTitle({
    ...(options.prTitle === undefined ? {} : { explicit: options.prTitle }),
    env,
    root,
  });
  return Promise.all([
    safely('branch', async () =>
      checkBranch(await branchName(root, env), await pinnedBranch(root, env)),
    ),
    safely('pr-title', async () => checkPrTitle(await title)),
    safely('pr-body', async () => checkPrBody(root, config.prBody, env)),
    safely('caused-by', async () => checkCausedBy(await title, root, env)),
    safely('workflows', async () => checkWorkflows(root)),
    safely('private', async () =>
      checkPrivate(root, {
        names: await privateNames(env),
        allowInternalRanges: config.allowInternalRanges,
      }),
    ),
    safely('secrets', async () => checkSecrets(root, 'files', env)),
    safely('frozen', async () => checkFrozen(root, env)),
    safely('fixed-tests', async () => checkFixedTests(root, env)),
    safely('docs', async () => checkDocs(root)),
    safely('prompt-tdd', async () => checkPromptTdd(root, env)),
    safely('context-budget', async () => checkContextBudget(root)),
    baseline === undefined
      ? safely('knip', async () => checkKnip(root))
      : safely('baseline', async () => checkBaseline(root, baseline, env)),
    safely('loosened', async () => checkLoosened(root)),
    safely('stubs', async () => checkStubs(root)),
    safely('pins', async () => checkPins(root)),
  ]);
}

/** Runs a rule; an error it throws becomes a finding instead of a crash. */
export async function safely(
  rule: string,
  run: () => Promise<RuleResult>,
): Promise<RuleResult> {
  try {
    return await run();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      rule,
      findings: [{ message: `rule failed: ${reason}` }],
      notices: [],
    };
  }
}

/**
 * Lint, format, types and tests, side by side. Tests run in UTC and with
 * `CI=true`, under which Bun fails a run that holds `test.only`: Oxlint's
 * test rules do not recognise `bun:test` imports (docs/spikes/lint-tools.md).
 */
async function runTools(
  root: string,
  env: Env,
  lint: boolean,
): Promise<ToolResult[]> {
  const bun = process.execPath;
  const lintFormat = env.GITHUB_ACTIONS === 'true' ? ['--format=github'] : [];
  const lintEnv = { ...env, OXLINT_TSGOLINT_PATH: tsgolintPath() };
  const tools: [string, string[], Env][] = [
    ...(lint
      ? [
          [
            'lint',
            [bun, toolBin('oxlint', 'oxlint'), ...lintFormat],
            lintEnv,
          ] satisfies [string, string[], Env],
        ]
      : []),
    ['format', [bun, toolBin('oxfmt', 'oxfmt'), '--check'], env],
    ['types', [bun, toolBin('typescript', 'tsc'), '--noEmit'], env],
    ['tests', [bun, 'test'], { ...env, TZ: 'UTC', CI: 'true' }],
  ];
  return Promise.all(
    tools.map(async ([name, command, toolEnv]) => {
      const result = await exec(command, { cwd: root, env: toolEnv });
      return {
        name,
        code: result.code,
        output: `${result.stdout}${result.stderr}`,
      };
    }),
  );
}

/** `--fix`: format, then apply the lint fixes, before the check runs. */
async function fix(root: string): Promise<void> {
  const bun = process.execPath;
  await exec([bun, toolBin('oxfmt', 'oxfmt')], { cwd: root });
  await exec([bun, toolBin('oxlint', 'oxlint'), '--fix'], {
    cwd: root,
    env: { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
  });
}

/** Prints every result; 0 when all passed, 1 otherwise. */
export function report(
  rules: readonly RuleResult[],
  tools: readonly ToolResult[],
  io: Io,
): number {
  const failed: string[] = [];
  for (const rule of rules) {
    io.log(`${rule.findings.length === 0 ? 'ok  ' : 'FAIL'}  ${rule.rule}`);
    for (const finding of rule.findings) {
      const place =
        finding.file === undefined
          ? ''
          : `${finding.file}${finding.line === undefined ? '' : `:${finding.line}`}: `;
      io.log(`        ${place}${finding.message}`);
    }
    for (const notice of rule.notices) io.log(`        note: ${notice}`);
    if (rule.findings.length > 0) failed.push(rule.rule);
  }
  for (const tool of tools) {
    io.log(
      `${tool.code === 0 ? 'ok  ' : 'FAIL'}  ${tool.name}${tool.code === 0 ? '' : ` (exit ${tool.code})`}`,
    );
    if (tool.code === 0) continue;
    failed.push(tool.name);
    const output =
      tool.name === 'tests' ? testFailures(tool.output) : tool.output;
    for (const line of output
      .trimEnd()
      .split('\n')
      .slice(-MAX_TOOL_OUTPUT_LINES))
      io.log(`        ${line}`);
  }
  if (failed.length === 0) return 0;
  io.error(`check failed: ${failed.join(', ')}`);
  return 1;
}

type Env = Record<string, string | undefined>;

export interface Io {
  log: (line: string) => void;
  error: (line: string) => void;
}

interface CheckOptions {
  readonly fix: boolean;
  readonly stagedSecrets: boolean;
  readonly baseline: boolean;
  readonly prune: boolean;
  readonly changed: boolean;
  readonly prTitle?: string;
  readonly base?: string;
}

interface ToolResult {
  readonly name: string;
  readonly code: number;
  readonly output: string;
}
