/**
 * `loopfactory check` (docs/plan/layout.md, section 3): every rule, then the repo's lint,
 * format, type check and tests. Each rule is pure code with the same result
 * locally and in CI; tools run side by side and each exit code is reported.
 *
 *   loopfactory check [--fix] [--pr-title <title>] [--changed [--base <ref>]]
 *                     [--only <parts>] [--shard <i>/<n>] [--skip-unaffected] [--no-cache]
 *                     [--ci] [--offline] [--short | --full]
 *   loopfactory check --ci-plan             the CI test shards and whether an agent wrote the PR, as JSON
 *   loopfactory check --staged-secrets      the pre-commit scan, nothing else
 *   loopfactory check --baseline [--prune]  record the lint baseline (docs/plan/coding-standards.md, 4.3)
 *
 * With `--changed`, lint, format, types and tests run only for what the
 * branch changed (`src/affected.ts`); the rules still run in full.
 *
 * Parts, so CI can run them as parallel jobs (`.github/workflows/check.yml`):
 * `--only` takes a comma list of `rules`, `lint`, `format`, `types`,
 * `tests` and `static` (lint, format and types); without it every part runs.
 * `--shard <i>/<n>` runs the i-th of n slices of the test files
 * (`bun test --shard`); `--ci-plan` prints the slices `check.testShards`
 * in `harness.config.ts` asks for. `--skip-unaffected` leaves out the test
 * files of `check.testInputs` that nothing they depend on changed
 * (`src/check/test-inputs.ts`); CI passes it on a pull request.
 *
 * Test files run side by side (`bun test --parallel`, unless
 * `check.parallelTests` is false), the slowest first once their times are
 * known. Lint, format, types and tests that passed on the same files are not
 * run again (`src/check/result-cache.ts`); `--no-cache` runs them.
 *
 * In an agent's session the result is short (`src/check/short-report.ts`): one
 * line when green, only what failed when red. `--short` and `--full` decide it.
 *
 * With a `lint-baseline.json`, lint and knip findings are compared with the
 * recorded counts instead of failing on any finding.
 *
 * Projects in another language run their toolchain module's steps beside
 * these tools (`src/toolchains/runner.ts`, ADR 0013): every project of
 * `harness.config.ts` (else the root) with a toolchain's marker file. Their
 * lint level is `check.lint`, `error` in an agent's session or for a pull
 * request an agent wrote (`effectiveLint`). Their gates go to the parts
 * above, plus the part `artifact` (a built component, validated, within
 * budget); a test shard runs them in shard 1 only. `--ci` adds the CI-only
 * steps (coverage, mutation on the change), `--offline` runs them without
 * network on what is already fetched. With `--changed` a project runs when a
 * changed file matches its toolchain's `affects`; `--fix` runs each
 * toolchain's fixes too (rustfmt).
 *
 * Exit codes: 0 green; 1 a rule or tool failed; 2 usage error.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  changedPaths,
  runChangedTools,
  toolchainProjects,
} from './affected.ts';
import { checkBase } from './check/base.ts';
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
import { checkCopies } from './check/copies.ts';
import { checkCrateLayers } from './check/crate-layers.ts';
import { checkCuratedDeps } from './check/curated-deps.ts';
import { checkDocs } from './check/docs.ts';
import { checkFileSize } from './check/file-size.ts';
import { checkFixedTests } from './check/fixed-tests.ts';
import { checkFrozen } from './check/frozen.ts';
import { checkGenerated } from './check/generated.ts';
import { checkHostSeam } from './check/host-seam.ts';
import { checkInterfaces } from './check/interfaces.ts';
import { checkKnip } from './check/knip.ts';
import { checkLessons } from './check/lessons.ts';
import { checkLoosened } from './check/loosened.ts';
import { checkManifestNames } from './check/manifest-names.ts';
import { checkPins } from './check/pins.ts';
import { checkPrBody } from './check/pr-body.ts';
import { checkTitle, prTitle, titleOrNone } from './check/pr-title.ts';
import { checkPrivate, privateNames } from './check/private.ts';
import { checkPromptTdd } from './check/prompt-tdd.ts';
import {
  filesKey,
  passedBefore,
  recordPass,
  stateDir,
  timingsFile,
  toolKey,
} from './check/result-cache.ts';
import { checkSecrets } from './check/secrets.ts';
import {
  exec,
  toolBin,
  tsgolintPath,
  withoutPrivateNames,
} from './check/shared.ts';
import type { RuleResult } from './check/shared.ts';
import { isShort, shortReport } from './check/short-report.ts';
import { checkStubs } from './check/stubs.ts';
import { bunfigTest, unaffectedTests } from './check/test-inputs.ts';
import { cutFailures, testFailures } from './check/test-output.ts';
import { checkToolchainConfig } from './check/toolchain-config.ts';
import { checkWorkflows } from './check/workflows.ts';
import { readHarnessConfig } from './harness-config.ts';
import type { CheckConfig, HarnessConfig } from './harness-config.ts';
import { nestedWebDirs } from './shape.ts';
import { toolchainsAt } from './toolchains/index.ts';
import {
  agentPullRequest,
  changeDiffs,
  fixToolchains,
  runToolchains,
} from './toolchains/runner.ts';
import { effectiveLint } from './toolchains/toolchain.ts';

const USAGE =
  'usage: loopfactory check [--fix] [--pr-title <title>] [--changed [--base <ref>]] [--only <parts>] [--shard <i>/<n>] [--skip-unaffected] [--no-cache] [--ci] [--offline] [--short | --full] | --ci-plan | --staged-secrets | --baseline [--prune]';
const PARTS = [
  'rules',
  'lint',
  'format',
  'types',
  'tests',
  'artifact',
] as const;
const STATIC_PARTS: readonly Part[] = ['lint', 'format', 'types'];
const MAX_TOOL_OUTPUT_LINES = 60;

export async function check(
  args: readonly string[],
  io: Io,
  env: Env = process.env,
  root: string = process.cwd(),
): Promise<number> {
  const options = parseCheckArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  // Taken out before any repo code runs (`harness.config.ts`, tests, tools).
  // Not a boundary: see `PRIVATE_ENV` in `src/check/shared.ts`.
  const privateEnv: Env = {
    LOOPFACTORY_PRIVATE_NAMES: env.LOOPFACTORY_PRIVATE_NAMES,
    LOOPFACTORY_PRIVATE_NAMES_FILE: env.LOOPFACTORY_PRIVATE_NAMES_FILE,
  };
  delete process.env.LOOPFACTORY_PRIVATE_NAMES;
  delete process.env.LOOPFACTORY_PRIVATE_NAMES_FILE;
  const safeEnv = withoutPrivateNames(env);
  if (options.stagedSecrets) {
    const result = await checkSecrets(root, 'staged', safeEnv);
    report([result], [], io);
    return result.findings.length === 0 ? 0 : 1;
  }
  if (options.baseline) {
    const baseline = await updateBaseline(root, options.prune, safeEnv);
    const total = Object.values(baseline.files)
      .flatMap((rules) => Object.values(rules))
      .reduce((sum, count) => sum + count, 0);
    io.log(`${BASELINE_FILE}: ${total} findings recorded`);
    return 0;
  }
  if (options.ciPlan) {
    const { testShards } = (await readHarnessConfig(root)).check;
    io.log(
      JSON.stringify({
        shards: shardList(testShards),
        agent: await agentPullRequest(root, safeEnv),
      }),
    );
    return 0;
  }
  const config = await readHarnessConfig(root);
  if (options.fix) {
    await fix(root, safeEnv);
    await fixToolchains(root, {
      projects: config.projects ?? [{ name: 'root', path: '.', stages: {} }],
      lint: effectiveLint(config.check.lint, safeEnv),
      env: safeEnv,
    });
  }
  const baseline = await readBaseline(root);
  const parts = new Set<Part>(options.only ?? PARTS);
  const [rules, tools, steps] = await Promise.all([
    parts.has('rules')
      ? runRules(root, options, safeEnv, baseline, config, privateEnv)
      : Promise.resolve([]),
    options.changed
      ? runChangedTools(root, {
          base: options.base,
          env: safeEnv,
          projects: config.projects,
          lint: baseline === undefined,
          hasTsconfig: (dir) => existsSync(join(root, dir, 'tsconfig.json')),
          parallelTests: config.check.parallelTests,
          ...(options.shard === undefined ? {} : { shard: options.shard }),
          include: (tool) => parts.has(partOf(tool)),
        })
      : runTools(root, safeEnv, {
          parts,
          webDirs: nestedWebDirs(config.projects ?? []),
          lint: baseline === undefined,
          check: config.check,
          shard: options.shard,
          skipUnaffected: options.skipUnaffected === true,
          cache: options.noCache !== true,
        }),
    toolchainSteps(root, options, safeEnv, config, parts),
  ]);
  const results = [...tools, ...steps];
  return isShort(options.short, safeEnv)
    ? shortReport(rules, results, io, report)
    : report(rules, results, io);
}

/**
 * The toolchain modules' steps for the repo's projects (else the root); a
 * test shard other than the first leaves them to shard 1.
 */
async function toolchainSteps(
  root: string,
  options: CheckOptions,
  env: Env,
  config: HarnessConfig,
  parts: ReadonlySet<Part>,
): Promise<ToolResult[]> {
  if (options.shard !== undefined && !options.shard.startsWith('1/')) return [];
  const all = config.projects ?? [{ name: 'root', path: '.', stages: {} }];
  let projects = all;
  if (options.changed) {
    const changed = await changedPaths(root, options.base, env);
    projects =
      changed === undefined ? [] : toolchainProjects(root, all, changed);
  }
  if (
    projects.every(
      (project) =>
        toolchainsAt(join(root, project.path), project.shape).length === 0,
    )
  )
    return [];
  const agent =
    config.check.lint === 'warn' && (await agentPullRequest(root, env));
  const ci = options.ci === true;
  return runToolchains(root, {
    projects,
    lint: effectiveLint(
      config.check.lint,
      agent ? { ...env, LOOPFACTORY_AGENT: '1' } : env,
    ),
    include: (part) => parts.has(part),
    cache: options.noCache !== true,
    ci,
    offline: options.offline === true,
    ...(ci ? { diffs: await changeDiffs(root, projects, env) } : {}),
    env,
  });
}

/** The part a tool of `check --changed` belongs to; a project's own stages go with the tests. */
function partOf(tool: string): Part {
  const name = tool.split(':')[0] ?? tool;
  return name === 'lint' || name === 'format' || name === 'types'
    ? name
    : 'tests';
}

/** `["1/3","2/3","3/3"]` for three shards. */
export function shardList(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);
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
    only?: Part[];
    shard?: string;
    skipUnaffected?: boolean;
    noCache?: boolean;
    ciPlan?: boolean;
    ci?: boolean;
    offline?: boolean;
    short?: boolean;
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
    else if (arg === '--skip-unaffected') options.skipUnaffected = true;
    else if (arg === '--no-cache') options.noCache = true;
    else if (arg === '--ci-plan') options.ciPlan = true;
    else if (arg === '--ci') options.ci = true;
    else if (arg === '--offline') options.offline = true;
    else if (arg === '--short') options.short = true;
    else if (arg === '--full') options.short = false;
    else if (arg === '--only' && index + 1 < args.length) {
      const only = parseParts(args[index + 1] ?? '');
      if (only === undefined) return undefined;
      options.only = only;
      index += 1;
    } else if (
      arg === '--shard' &&
      index + 1 < args.length &&
      validShard(args[index + 1] ?? '')
    ) {
      options.shard = args[index + 1] ?? '';
      index += 1;
    } else if (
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
  const special = options.stagedSecrets || options.baseline;
  const partFlags =
    options.only !== undefined ||
    options.shard !== undefined ||
    options.skipUnaffected === true ||
    options.noCache === true ||
    options.ci === true ||
    options.offline === true ||
    options.short !== undefined;
  if (special && (partFlags || options.ciPlan === true)) return undefined;
  if (options.ciPlan === true && args.length > 1) return undefined;
  const tests = options.only === undefined || options.only.includes('tests');
  if (
    !tests &&
    (options.shard !== undefined || options.skipUnaffected === true)
  )
    return undefined;
  if (options.changed && options.skipUnaffected === true) return undefined;
  return options;
}

/** `i/n` with 1 <= i <= n. */
function validShard(text: string): boolean {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(text);
  return match !== null && Number(match[1]) <= Number(match[2]);
}

/** A `--only` list; `static` is lint, format and types. Undefined for an unknown part. */
function parseParts(text: string): Part[] | undefined {
  const parts = new Set<Part>();
  for (const name of text.split(',')) {
    if (name === 'static') for (const part of STATIC_PARTS) parts.add(part);
    else if (isPart(name)) parts.add(name);
    else return undefined;
  }
  return parts.size === 0 ? undefined : PARTS.filter((part) => parts.has(part));
}

function isPart(name: string): name is Part {
  return (PARTS as readonly string[]).includes(name);
}

async function runRules(
  root: string,
  options: CheckOptions,
  env: Env,
  baseline: Baseline | undefined,
  config: HarnessConfig,
  privateEnv: Env,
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
    safely('base', async () => checkBase(root, env)),
    safely('pr-title', async () => checkTitle(title)),
    safely('pr-body', async () => checkPrBody(root, config.prBody, env)),
    safely('caused-by', async () =>
      checkCausedBy(await titleOrNone(title), root, env),
    ),
    safely('workflows', async () => checkWorkflows(root)),
    safely('private', async () =>
      checkPrivate(root, {
        names: await privateNames(privateEnv),
        allowInternalRanges: config.allowInternalRanges,
        publicFixtures: config.publicFixtures,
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
    safely('loosened', async () => checkLoosened(root, config.projects, env)),
    safely('toolchain-config', async () => checkToolchainConfig(root)),
    safely('stubs', async () => checkStubs(root)),
    safely('pins', async () => checkPins(root)),
    safely('lessons', async () => checkLessons(root, config.check.lint, env)),
    safely('copies', async () => checkCopies(root, config.copies)),
    safely('file-size', async () =>
      checkFileSize(root, config.fileSize, config.check.lint, env),
    ),
    safely('generated', async () =>
      checkGenerated(root, config.generated, env),
    ),
    safely('interfaces', async () =>
      checkInterfaces(root, config.interfaces, env),
    ),
    safely('crate-layers', async () =>
      checkCrateLayers(root, config.rust.layers, config.projects, env),
    ),
    safely('host-seam', async () =>
      checkHostSeam(root, undefined, config.projects),
    ),
    safely('manifest-names', async () => checkManifestNames(root)),
    safely('curated-deps', async () =>
      checkCuratedDeps(root, config.curated, env),
    ),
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
 * Lint, format, types and tests of `parts`, side by side. Tests run in UTC
 * and with `CI=true`, under which Bun fails a run that holds `test.only`:
 * Oxlint's test rules do not recognise `bun:test` imports
 * (docs/spikes/lint-tools.md). A tool whose key passed before is not run
 * (`src/check/result-cache.ts`).
 */
async function runTools(
  root: string,
  env: Env,
  request: ToolRequest,
): Promise<ToolResult[]> {
  const bun = process.execPath;
  const lintFormat = env.GITHUB_ACTIONS === 'true' ? ['--format=github'] : [];
  const lintEnv = { ...env, OXLINT_TSGOLINT_PATH: tsgolintPath() };
  const tools: Tool[] = [];
  if (request.lint && request.parts.has('lint'))
    tools.push({
      name: 'lint',
      command: [bun, toolBin('oxlint', 'oxlint'), ...lintFormat],
      args: lintFormat,
      env: lintEnv,
    });
  if (request.parts.has('format'))
    tools.push({
      name: 'format',
      command: [bun, toolBin('oxfmt', 'oxfmt'), '--check'],
      args: ['--check'],
      env,
    });
  if (request.parts.has('types'))
    tools.push(
      {
        name: 'types',
        command: [bun, toolBin('typescript', 'tsc'), '--noEmit'],
        args: ['--noEmit'],
        env,
      },
      ...request.webDirs.map((dir) => ({
        name: `types:${dir}`,
        command: [bun, toolBin('typescript', 'tsc'), '--noEmit', '-p', dir],
        args: ['--noEmit', '-p', dir],
        env,
      })),
    );
  const notes: string[] = [];
  if (request.parts.has('tests')) {
    const tests = await testTool(root, request, env);
    notes.push(...tests.notes);
    tools.push({ ...tests.tool, env: { ...env, TZ: 'UTC', CI: 'true' } });
  }
  const results = await runCached(root, tools, request.cache);
  return results.map((result) =>
    result.name === 'tests'
      ? { ...result, notes: [...notes, ...(result.notes ?? [])] }
      : result,
  );
}

/**
 * Runs `tools` side by side in `root`. With `cache`, a tool whose key
 * passed before is not run, and a pass is recorded only when the files
 * still have the key they had before the run: an edit while it ran (an
 * agent fixing code meanwhile) records nothing.
 */
export async function runCached(
  root: string,
  tools: readonly Tool[],
  cache: boolean,
): Promise<ToolResult[]> {
  const state = cache ? await stateDir(root) : undefined;
  const files = state === undefined ? undefined : await filesKey(root);
  return Promise.all(
    tools.map(async (tool) => {
      if (tool.command.length === 0)
        return { name: tool.name, code: 0, output: '' };
      const key =
        files === undefined ? undefined : toolKey(files, tool.name, tool.args);
      if (
        key !== undefined &&
        state !== undefined &&
        (await passedBefore(state, key))
      )
        return {
          name: tool.name,
          code: 0,
          output: '',
          notes: ['passed before on these files (--no-cache runs it)'],
        };
      const result = await exec(tool.command, { cwd: root, env: tool.env });
      if (
        result.code === 0 &&
        key !== undefined &&
        state !== undefined &&
        (await filesKey(root)) === files
      )
        await recordPass(state, key);
      return {
        name: tool.name,
        code: result.code,
        output: `${result.stdout}${result.stderr}`,
      };
    }),
  );
}

/**
 * The `bun test` run: side by side unless `check.parallelTests` is false,
 * one shard, without the files `--skip-unaffected` leaves out. Unsharded, it
 * reads and updates the file times in the worktree's git directory, so the
 * slowest files start first; a shard never does, as every shard must split
 * the same way.
 */
async function testTool(
  root: string,
  request: ToolRequest,
  env: Env,
): Promise<{ tool: Omit<Tool, 'env'>; notes: string[] }> {
  const args: string[] = [];
  const notes: string[] = [];
  if (request.check.parallelTests) args.push('--parallel');
  if (request.shard !== undefined) args.push(`--shard=${request.shard}`);
  if (request.skipUnaffected) {
    const skipped: string[] = await unaffectedTests(
      root,
      request.check.testInputs,
      env,
    ).catch((error: unknown) => {
      notes.push(error instanceof Error ? error.message : String(error));
      return [];
    });
    if (skipped.length > 0) {
      notes.push(
        `${skipped.length} test files skipped, nothing they depend on changed: ${skipped.join(', ')}`,
      );
      const { pathIgnorePatterns } = await bunfigTest(root);
      args.push(...ignoreArgs(pathIgnorePatterns, skipped));
    }
  }
  const file =
    request.shard === undefined ? await timingsFile(root) : undefined;
  const timings =
    file === undefined ? [] : [`--timings=${file}`, '--update-timings'];
  return {
    tool: {
      name: 'tests',
      command: [process.execPath, 'test', ...args, ...timings],
      args,
    },
    notes,
  };
}

/**
 * The `bun test` flags that leave out `skipped`: one flag per pattern, with
 * the `bunfig.toml` patterns again, as a pattern on the command line replaces
 * them; `--pass-with-no-tests`, as every file may be left out.
 */
export function ignoreArgs(
  bunfigPatterns: readonly string[],
  skipped: readonly string[],
): string[] {
  if (skipped.length === 0) return [];
  return [
    '--pass-with-no-tests',
    ...[...bunfigPatterns, ...skipped].map(
      (pattern) => `--path-ignore-patterns=${pattern}`,
    ),
  ];
}

/** `--fix`: format, then apply the lint fixes, before the check runs. */
async function fix(root: string, env: Env): Promise<void> {
  const bun = process.execPath;
  await exec([bun, toolBin('oxfmt', 'oxfmt')], { cwd: root, env });
  await exec([bun, toolBin('oxlint', 'oxlint'), '--fix'], {
    cwd: root,
    env: { ...env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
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
    for (const note of tool.notes ?? []) io.log(`        note: ${note}`);
    if (
      tool.code === 0 &&
      tool.showOutput === true &&
      tool.output.trim() !== ''
    )
      for (const line of lastLines(tool.output)) io.log(`        ${line}`);
    if (tool.code === 0) continue;
    failed.push(tool.name);
    const output =
      tool.name === 'tests' ? testFailures(tool.output) : tool.output;
    if (tool.name === 'tests')
      for (const line of cutFailures(output, MAX_TOOL_OUTPUT_LINES))
        io.log(`        ${line}`);
    for (const line of lastLines(output)) io.log(`        ${line}`);
  }
  if (failed.length === 0) return 0;
  io.error(`check failed: ${failed.join(', ')}`);
  return 1;
}

/** The last lines of a tool's output that `report` prints. */
function lastLines(output: string): string[] {
  return output.trimEnd().split('\n').slice(-MAX_TOOL_OUTPUT_LINES);
}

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
  readonly only?: readonly Part[];
  readonly shard?: string;
  readonly skipUnaffected?: boolean;
  readonly noCache?: boolean;
  readonly ciPlan?: boolean;
  /** CI's run: the CI-only toolchain steps run too. */
  readonly ci?: boolean;
  /** No network: toolchains use what is already fetched. */
  readonly offline?: boolean;
  /** The short report or the full one; the session decides without it. */
  readonly short?: boolean;
}

export interface ToolResult {
  readonly name: string;
  readonly code: number;
  readonly output: string;
  readonly notes?: readonly string[];
  /** Print the output of a pass too: the findings a `warn` run reports without failing. */
  readonly showOutput?: boolean;
}

interface ToolRequest {
  readonly parts: ReadonlySet<Part>;
  /** Nested Bun projects (a wasm app's `web/`), each typechecked with its own tsconfig. */
  readonly webDirs: readonly string[];
  /** Lint runs as a tool, not through the baseline rule. */
  readonly lint: boolean;
  readonly check: CheckConfig;
  readonly shard: string | undefined;
  readonly skipUnaffected: boolean;
  readonly cache: boolean;
}

export interface Tool {
  readonly name: string;
  /** Empty: nothing to run, the tool passes. */
  readonly command: readonly string[];
  /** The arguments that change the result: part of the cache key. */
  readonly args: readonly string[];
  readonly env: Env;
}

type Part = (typeof PARTS)[number];

type Env = Record<string, string | undefined>;
