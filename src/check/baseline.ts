/**
 * The lint baseline (docs/plan/coding-standards.md, section 4.3): an existing repo records its current
 * violations in `lint-baseline.json`, a count per file and rule, Oxlint's and
 * knip's alike. The baseline may only shrink.
 *
 * - More violations than recorded: red, and all of them are shown.
 * - Fewer than recorded: red until `check --baseline --prune` lowers the count.
 * - A count rises or an entry is added against the base branch: red, unless
 *   the same change moves the harness pin.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HARNESS_PACKAGE } from '../harness-facts.ts';
import { checkKnip } from './knip.ts';
import {
  baseCommit,
  exec,
  gitFile,
  isRecord,
  toolBin,
  tsgolintPath,
} from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

export const BASELINE_FILE = 'lint-baseline.json';
const RULE = 'baseline';

/** The `baseline` rule: lint and knip findings compared with the recorded counts. */
export async function checkBaseline(
  root: string,
  baseline: Baseline,
  env: Env,
): Promise<RuleResult> {
  const current = await currentFindings(root, env);
  const findings = compareCounts(current, baseline);
  findings.push(...(await growthFindings(root, baseline, env)));
  return { rule: RULE, findings, notices: [] };
}

/** `check --baseline`: records the current counts; with `prune`, only lowers recorded ones. */
export async function updateBaseline(
  root: string,
  prune: boolean,
  env: Env,
): Promise<Baseline> {
  const counts = countFindings(await currentFindings(root, env));
  const recorded = await readBaseline(root);
  const files: Record<string, Record<string, number>> = {};
  if (!prune || recorded === undefined) Object.assign(files, counts);
  else
    for (const [file, rules] of Object.entries(recorded.files))
      for (const [rule, count] of Object.entries(rules)) {
        const now = Math.min(count, counts[file]?.[rule] ?? 0);
        if (now > 0) files[file] = { ...files[file], [rule]: now };
      }
  const baseline = { files };
  await writeBaseline(root, baseline);
  return baseline;
}

/** Lint and knip findings, each tagged with its rule. */
async function currentFindings(root: string, env: Env): Promise<RuleFinding[]> {
  const [lint, knip] = await Promise.all([
    lintFindings(root, env),
    checkKnip(root),
  ]);
  const knipFindings = knip.findings.map((finding) => ({
    ...finding,
    rule: `knip/${finding.message.split(':')[0] ?? 'finding'}`,
  }));
  return [...lint, ...knipFindings];
}

/** Oxlint's findings, from its JSON output. */
async function lintFindings(root: string, env: Env): Promise<RuleFinding[]> {
  const result = await exec(
    [process.execPath, toolBin('oxlint', 'oxlint'), '--format=json'],
    {
      cwd: root,
      env: { ...env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
    },
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = undefined;
  }
  const diagnostics =
    isRecord(parsed) && Array.isArray(parsed.diagnostics)
      ? parsed.diagnostics
      : undefined;
  if (
    diagnostics === undefined ||
    (result.code !== 0 && diagnostics.length === 0)
  )
    throw new Error(
      `oxlint failed: ${result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`}`,
    );
  return diagnostics.filter(isRecord).map((diagnostic) => {
    const labels = Array.isArray(diagnostic.labels) ? diagnostic.labels : [];
    const first: unknown = labels[0];
    const span = isRecord(first) && isRecord(first.span) ? first.span : {};
    return {
      rule: ruleId(String(diagnostic.code)),
      file: String(diagnostic.filename),
      ...(typeof span.line === 'number' ? { line: span.line } : {}),
      message: String(diagnostic.message),
    };
  });
}

/** Oxlint's `plugin(rule)` as the config spells it: `plugin/rule`, core rules bare. */
export function ruleId(code: string): string {
  const match = /^([\w-]+)\((.+)\)$/.exec(code);
  if (match === null) return code;
  const [, plugin, rule] = match;
  return plugin === 'eslint' ? (rule ?? code) : `${plugin ?? ''}/${rule ?? ''}`;
}

/** Findings for counts above or below the recorded ones. */
export function compareCounts(
  findings: readonly RuleFinding[],
  baseline: Baseline,
): Finding[] {
  const counts = countFindings(findings);
  const problems: Finding[] = [];
  const files = new Set([
    ...Object.keys(counts),
    ...Object.keys(baseline.files),
  ]);
  for (const file of [...files].toSorted()) {
    const rules = new Set([
      ...Object.keys(counts[file] ?? {}),
      ...Object.keys(baseline.files[file] ?? {}),
    ]);
    for (const rule of [...rules].toSorted()) {
      const now = counts[file]?.[rule] ?? 0;
      const recorded = baseline.files[file]?.[rule] ?? 0;
      if (now > recorded) {
        problems.push({
          file,
          message: `${rule}: ${now} found, ${recorded} recorded`,
        });
        for (const finding of findings)
          if ((finding.file ?? '(repo)') === file && finding.rule === rule)
            problems.push({
              ...finding,
              message: `  ${rule}: ${finding.message}`,
            });
      } else if (now < recorded)
        problems.push({
          file,
          message: `${rule}: ${now} found, ${recorded} recorded; run \`loopfactory check --baseline --prune\` so the baseline shrinks`,
        });
    }
  }
  return problems;
}

function countFindings(
  findings: readonly RuleFinding[],
): Record<string, Record<string, number>> {
  const counts: Record<string, Record<string, number>> = {};
  for (const finding of findings) {
    const file = finding.file ?? '(repo)';
    const rules = (counts[file] ??= {});
    rules[finding.rule] = (rules[finding.rule] ?? 0) + 1;
  }
  return counts;
}

/** A grown count or a new entry against the base branch is red unless the harness pin moved too. */
export async function growthFindings(
  root: string,
  baseline: Baseline,
  env: Env,
): Promise<Finding[]> {
  const commit = await baseCommit(root, env);
  if (commit === undefined)
    return [
      {
        message:
          'no base commit found (fetch the base branch): baseline growth not compared',
      },
    ];
  const before = await gitFile(root, commit, BASELINE_FILE);
  const old = before === undefined ? { files: {} } : parseBaseline(before);
  const grown: Finding[] = [];
  for (const [file, rules] of Object.entries(baseline.files))
    for (const [rule, count] of Object.entries(rules)) {
      const was = old.files[file]?.[rule] ?? 0;
      if (count > was)
        grown.push({
          file,
          message: `${rule}: baseline grew from ${was} to ${count}`,
        });
    }
  if (grown.length === 0) return [];
  const pinBefore = harnessPin(
    (await gitFile(root, commit, 'package.json')) ?? '',
  );
  const pinNow = harnessPin(
    await readFile(join(root, 'package.json'), 'utf8').catch(() => ''),
  );
  if (pinNow !== undefined && pinNow !== pinBefore) return [];
  return grown.map((finding) => ({
    ...finding,
    message: `${finding.message}; the baseline grows only in the PR that moves the harness pin`,
  }));
}

function harnessPin(manifest: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(manifest);
    if (!isRecord(parsed)) return undefined;
    for (const key of ['dependencies', 'devDependencies']) {
      const section = parsed[key];
      if (isRecord(section) && typeof section[HARNESS_PACKAGE] === 'string')
        return section[HARNESS_PACKAGE];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function readBaseline(
  root: string,
): Promise<Baseline | undefined> {
  try {
    return parseBaseline(await readFile(join(root, BASELINE_FILE), 'utf8'));
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function parseBaseline(text: string): Baseline {
  const parsed: unknown = JSON.parse(text);
  const files: Record<string, Record<string, number>> = {};
  if (isRecord(parsed) && isRecord(parsed.files))
    for (const [file, rules] of Object.entries(parsed.files))
      if (isRecord(rules))
        files[file] = Object.fromEntries(
          Object.entries(rules).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number',
          ),
        );
  return { files };
}

/** Writes the baseline with sorted keys, so its diff shows only real changes. */
export async function writeBaseline(
  root: string,
  baseline: Baseline,
): Promise<void> {
  const files: Record<string, Record<string, number>> = {};
  for (const file of Object.keys(baseline.files).toSorted()) {
    const rules = baseline.files[file] ?? {};
    files[file] = Object.fromEntries(
      Object.keys(rules)
        .toSorted()
        .map((rule) => [rule, rules[rule] ?? 0]),
    );
  }
  await writeFile(
    join(root, BASELINE_FILE),
    `${JSON.stringify({ files }, undefined, 2)}\n`,
  );
}

type Env = Record<string, string | undefined>;

export interface Baseline {
  files: Record<string, Record<string, number>>;
}

/** A finding with the rule that made it. */
interface RuleFinding extends Finding {
  readonly rule: string;
}
