/**
 * Unused-code rule (docs/plan/coding-standards.md, section 4.1): knip reports unused files, exports,
 * types and dependencies, and dependencies that are used but not declared.
 * It runs under Bun with the repo's own `knip.config.ts`, which extends
 * `@nielshen/loopfactory/knip`.
 */
import { exec, isRecord, toolBin } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'knip';
const LABELS: Record<string, string> = {
  binaries: 'unlisted binary',
  dependencies: 'unused dependency',
  devDependencies: 'unused devDependency',
  duplicates: 'duplicate export',
  enumMembers: 'unused enum member',
  exports: 'unused export',
  files: 'unused file',
  namespaceMembers: 'unused namespace member',
  optionalPeerDependencies: 'unused optional peer dependency',
  types: 'unused type',
  unlisted: 'unlisted dependency',
  unresolved: 'unresolved import',
};

export async function checkKnip(root: string): Promise<RuleResult> {
  const run = await exec(
    [
      process.execPath,
      toolBin('knip', 'knip-bun'),
      '--no-progress',
      '--reporter',
      'json',
    ],
    { cwd: root },
  );
  const findings = parseReport(run.stdout);
  if (findings === undefined || (run.code !== 0 && findings.length === 0)) {
    const reason =
      run.stderr.trim() === '' ? `exit ${run.code}` : run.stderr.trim();
    return {
      rule: RULE,
      findings: [{ message: `knip failed: ${reason}` }],
      notices: [],
    };
  }
  return { rule: RULE, findings, notices: [] };
}

/** The findings of knip's JSON report, or `undefined` when there is none. */
function parseReport(stdout: string): Finding[] | undefined {
  const start = stdout.indexOf('{');
  if (start === -1) return undefined;
  let report: unknown;
  try {
    report = JSON.parse(stdout.slice(start));
  } catch {
    return undefined;
  }
  if (!isRecord(report) || !Array.isArray(report.issues)) return undefined;
  return report.issues
    .filter(isRecord)
    .flatMap((issue) => issueFindings(issue));
}

/**
 * One finding per item of each category. A category may hold groups (an
 * array of items, as for duplicates); a group becomes one finding that names
 * all of its items, at the first item's line.
 */
function issueFindings(issue: Record<string, unknown>): Finding[] {
  const file = typeof issue.file === 'string' ? { file: issue.file } : {};
  return Object.entries(issue).flatMap(([key, value]) => {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry: unknown) => {
      const items = (Array.isArray(entry) ? entry : [entry]).filter(isRecord);
      const first = items[0];
      if (first === undefined) return [];
      const names = items.map((item) => String(item.name)).join(', ');
      const line = typeof first.line === 'number' ? { line: first.line } : {};
      return [{ ...file, ...line, message: `${LABELS[key] ?? key}: ${names}` }];
    });
  });
}
