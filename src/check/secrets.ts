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
import { access, constants, lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSkippedByName, withCopies } from './scan-copies.ts';
import type { Copies } from './scan-copies.ts';
import { exec, isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';
import { copyStagedFiles } from './staged-files.ts';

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

/** The leaks of the staged files, scanned as plain files. */
async function stagedLeaks(scanner: Scanner): Promise<Finding[]> {
  return withCopies(async (copies) => {
    await copyStagedFiles(scanner.root, copies);
    return leaksInCopies(scanner, copies);
  });
}

/** The leaks in the repo's files, and a finding for each file nobody could scan. */
async function leaksIn(scanner: Scanner): Promise<Finding[]> {
  const leaks = await scan(scanner, scanner.root);
  const files = await repoFiles(scanner.root);
  // gitleaks spells a name as the disk does, git on macOS composed (`ü` as one letter).
  const names = new Map(files.map((file) => [file.normalize(), file]));
  const unread: Finding[] = [];
  const skipped = await withCopies(async (copies) => {
    for (const file of files) {
      const path = join(scanner.root, file);
      try {
        // The scanner does not follow a link, which can lead out of the repo.
        if (isSkippedByName(file) && !(await lstat(path)).isSymbolicLink())
          await copies.add(file, await readFile(path));
        else await access(path, constants.R_OK);
      } catch {
        unread.push({
          file,
          message: 'cannot be read, so not scanned for secrets',
        });
      }
    }
    return leaksInCopies(scanner, copies);
  });
  return [
    ...leaks.flatMap(({ file: found, finding }) => {
      if (found === undefined) return [finding];
      const file = names.get(found.normalize());
      return file === undefined || isSkippedByName(file)
        ? []
        : [{ ...finding, file }];
    }),
    ...skipped,
    ...unread,
  ];
}

/** The leaks in the copies, under the names of the originals. */
async function leaksInCopies(
  scanner: Scanner,
  copies: Copies,
): Promise<Finding[]> {
  const ignored = await ignoredLeaks(scanner.root);
  const findings: Finding[] = [];
  for (const { dir, paths } of copies.places)
    for (const { file = '', rule, finding } of await scan(scanner, dir)) {
      const path =
        paths.get(file) ??
        [...paths].find(([name]) => sameName(name, file))?.[1] ??
        file;
      if (path !== file && ignored.has(`${path}:${rule}:${finding.line ?? 0}`))
        continue;
      findings.push({ ...finding, file: path });
    }
  return findings;
}

/** The lines of the repo's `.gitleaksignore`, which name a leak by the original's path. */
async function ignoredLeaks(root: string): Promise<ReadonlySet<string>> {
  const text = await readFile(join(root, '.gitleaksignore'), 'utf8').catch(
    () => '',
  );
  return new Set(text.split('\n').map((line) => line.trim()));
}

/** Whether a disk that ignores case or composition takes two names for one. */
function sameName(left: string, right: string): boolean {
  return left.normalize().toLowerCase() === right.normalize().toLowerCase();
}

/** The leaks gitleaks reports below `dir`; throws when it could not scan. */
async function scan(scanner: Scanner, dir: string): Promise<Leak[]> {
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
function parseReport(stdout: string): Leak[] | undefined {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(report) || !report.every(isRecord)) return undefined;
  return report.map((leak) => ({
    file: typeof leak.File === 'string' ? leak.File : undefined,
    rule: String(leak.RuleID),
    finding: {
      ...(typeof leak.StartLine === 'number' ? { line: leak.StartLine } : {}),
      message: `possible secret (${String(leak.RuleID)}), redacted`,
    },
  }));
}

type ScanMode = 'files' | 'staged';

interface Scanner {
  readonly binary: string;
  readonly config: string;
  readonly root: string;
}

interface Leak {
  /** As the scanner spells it, below the directory it scanned. */
  readonly file: string | undefined;
  readonly rule: string;
  readonly finding: Finding;
}
