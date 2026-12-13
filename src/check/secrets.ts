/**
 * Secret rule (docs/plan/open-source.md, section 13): gitleaks at a pinned version with the
 * harness's `.gitleaks.toml`. `files` scans the repo's files (ignored ones
 * are dropped from the result); `staged` scans only the staged changes and
 * is the one local hook (ADR 0005). Secrets are redacted in every message.
 *
 * gitleaks is a pinned binary, not an npm package: CI installs the release
 * archive and checks its SHA-256; CONTRIBUTING.md says how to install it
 * locally. A missing or other version is a finding, never a silent pass.
 */
import { fileURLToPath } from 'node:url';
import { exec, isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

export const GITLEAKS_VERSION = '8.30.1';
const RULE = 'secrets';
const CONFIG = fileURLToPath(new URL('../../.gitleaks.toml', import.meta.url));

export async function checkSecrets(
  root: string,
  mode: ScanMode,
  env = process.env,
): Promise<RuleResult> {
  const binary = env.GITLEAKS_BIN ?? 'gitleaks';
  const version = await exec([binary, 'version'], { cwd: root });
  const versionFinding =
    version.code === 0
      ? gitleaksVersionFinding(version.stdout)
      : {
          message: `gitleaks ${GITLEAKS_VERSION} not found (${binary}); see CONTRIBUTING.md`,
        };
  if (versionFinding !== undefined)
    return { rule: RULE, findings: [versionFinding], notices: [] };
  const target =
    mode === 'staged' ? ['git', '--pre-commit', '--staged'] : ['dir'];
  const scan = await exec(
    [
      binary,
      ...target,
      '--config',
      CONFIG,
      '--no-banner',
      '--redact',
      '--report-format',
      'json',
      '--report-path',
      '-',
      '.',
    ],
    { cwd: root },
  );
  if (scan.code !== 0 && scan.code !== 1) {
    return {
      rule: RULE,
      findings: [{ message: `gitleaks failed: ${scan.stderr.trim()}` }],
      notices: [],
    };
  }
  const leaks = parseReport(scan.stdout);
  if (mode === 'staged') return { rule: RULE, findings: leaks, notices: [] };
  const files = new Set(await repoFiles(root));
  return {
    rule: RULE,
    findings: leaks.filter(
      (leak) => leak.file !== undefined && files.has(leak.file),
    ),
    notices: [],
  };
}

export function gitleaksVersionFinding(output: string): Finding | undefined {
  const found = output.trim().replace(/^v/, '');
  if (found === GITLEAKS_VERSION) return undefined;
  return {
    message: `gitleaks ${found} found, ${GITLEAKS_VERSION} pinned; see CONTRIBUTING.md`,
  };
}

function parseReport(stdout: string): Finding[] {
  const start = stdout.indexOf('[');
  if (start === -1) return [];
  const report: unknown = JSON.parse(stdout.slice(start));
  if (!Array.isArray(report)) return [];
  return report.filter(isRecord).map((leak) => {
    const file = typeof leak.File === 'string' ? leak.File : undefined;
    const line =
      typeof leak.StartLine === 'number' ? leak.StartLine : undefined;
    const message = `possible secret (${String(leak.RuleID)}), redacted`;
    return {
      ...(file === undefined ? {} : { file }),
      ...(line === undefined ? {} : { line }),
      message,
    };
  });
}

type ScanMode = 'files' | 'staged';
