/**
 * Secret rule (docs/plan/open-source.md, section 13): gitleaks at a pinned version with the
 * harness's `.gitleaks.toml`. `files` scans the repo's files (ignored ones
 * are dropped from the result); `staged` scans only the staged files, whole
 * and as the index holds them, and is the one local hook (ADR 0005). Secrets are redacted in every message.
 *
 * gitleaks is a pinned binary, not an npm package: CI installs the release
 * archive and checks its SHA-256; CONTRIBUTING.md says how to install it
 * locally. A missing or other version is a finding, never a silent pass, and
 * so is a scan that failed or whose report cannot be read.
 */
import { access, constants, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';
import { writeStagedFiles } from './staged-files.ts';

export const GITLEAKS_VERSION = '8.30.1';
const RULE = 'secrets';
const CONFIG = fileURLToPath(new URL('../../.gitleaks.toml', import.meta.url));
/** Our own exit code for leaks: gitleaks exits 1 for them by default, and for its errors too. */
const LEAKS_FOUND = 87;

export async function checkSecrets(
  root: string,
  mode: ScanMode,
  env = process.env,
  config = CONFIG,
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
  const scanner = { binary, config, root };
  try {
    const findings =
      mode === 'staged' ? await stagedLeaks(scanner) : await leaksIn(scanner);
    return { rule: RULE, findings, notices: [] };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      rule: RULE,
      findings: [{ message: `the scan for secrets failed: ${reason}` }],
      notices: [],
    };
  }
}

/** The leaks of the staged files, scanned as plain files in a directory of their own. */
async function stagedLeaks(scanner: Scanner): Promise<Finding[]> {
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-staged-'));
  try {
    return await scan(scanner, await writeStagedFiles(scanner.root, dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The leaks in the repo's files, and a finding for each file nobody could scan. */
async function leaksIn(scanner: Scanner): Promise<Finding[]> {
  const leaks = await scan(scanner, scanner.root);
  const files = await repoFiles(scanner.root);
  // gitleaks spells a name as the disk does, git on macOS composed (`ü` as one letter).
  const names = new Map(files.map((file) => [file.normalize(), file]));
  const unread = await Promise.all(
    files.map(async (file) =>
      access(join(scanner.root, file), constants.R_OK).then(
        () => [],
        () => [{ file, message: 'cannot be read, so not scanned for secrets' }],
      ),
    ),
  );
  return [
    ...leaks.flatMap((leak) => {
      if (leak.file === undefined) return [leak];
      const file = names.get(leak.file.normalize());
      return file === undefined ? [] : [{ ...leak, file }];
    }),
    ...unread.flat(),
  ];
}

/** The leaks gitleaks reports below `dir`; throws when it could not scan. */
async function scan(scanner: Scanner, dir: string): Promise<Finding[]> {
  const result = await exec(
    [
      scanner.binary,
      'dir',
      '--config',
      scanner.config,
      '--gitleaks-ignore-path',
      scanner.root,
      '--exit-code',
      String(LEAKS_FOUND),
      '--no-banner',
      '--redact',
      '--report-format',
      'json',
      '--report-path',
      '-',
      '.',
    ],
    { cwd: dir },
  );
  if (result.code !== 0 && result.code !== LEAKS_FOUND)
    throw new Error(result.stderr.trim() || `exit ${result.code}`);
  const leaks = parseReport(result.stdout);
  if (leaks === undefined)
    throw new Error('it wrote no report that can be read');
  if (result.code === LEAKS_FOUND && leaks.length === 0)
    throw new Error('it found leaks, and its report names none');
  return leaks;
}

export function gitleaksVersionFinding(output: string): Finding | undefined {
  const found = output.trim().replace(/^v/, '');
  if (found === GITLEAKS_VERSION) return undefined;
  return {
    message: `gitleaks ${found} found, ${GITLEAKS_VERSION} pinned; see CONTRIBUTING.md`,
  };
}

/** The leaks of a JSON report; undefined when it is missing or not a list of leaks. */
function parseReport(stdout: string): Finding[] | undefined {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(report) || !report.every(isRecord)) return undefined;
  return report.map((leak) => {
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

interface Scanner {
  readonly binary: string;
  readonly config: string;
  readonly root: string;
}
