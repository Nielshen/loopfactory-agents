/**
 * Private-content rule (docs/plan/open-source.md, section 13): no home-directory path, e-mail
 * address or IP address in the repo's files, and none of the names on the
 * private names list. That list is never stored in the repo: CI passes it in
 * `LOOPFACTORY_PRIVATE_NAMES` from a repository secret, a local run reads the
 * file in `LOOPFACTORY_PRIVATE_NAMES_FILE` or `~/.config/loopfactory/private-names.txt`.
 * A finding names a listed name only by its number, so a log never shows it.
 *
 * The RFC 1918 ranges, link-local (`169.254/16`) and CGNAT
 * (`100.64/10`) name no one's private data, only an address plan: with
 * `private.allowInternalRanges` in `harness.config.ts` (default on for a
 * product whose `dataBoundary` is `internal`) they pass. A public IP never
 * does. A four-part version (`v1.2.3.4`, `1.2.3.4-beta`) is no IP.
 *
 * In a repo whose data boundary is public, the files of `publicFixtures`
 * are held to an allow-list of documentation hosts and addresses
 * (`public-fixtures.ts`): there every IPv4 outside the documentation ranges
 * and loopback is red whatever the switch says, an e-mail domain must be
 * reserved too, and host names and IPv6 addresses are scanned as well. A
 * fixture line is read unescaped (`\/`, `%XX`), and a four-part version
 * after a package name (`pkg==1.2.3.x`) or as a `version` value is no IP.
 *
 * `private-allowlist.json` allows a legitimate match: a list of
 * `{ path, pattern, reason }`, where `path` is a repo file or a glob over
 * repo files (one entry for a generated tree, never wildcards alone) and `pattern` the
 * found text as a masked literal, every `.` and `/` escaped and no wildcard
 * (a public support address, a documented IP). It never allows a listed
 * private name, and secrets stay with gitleaks. An entry without a reason
 * of three words or more,
 * with a pattern that is no masked literal or that allows nothing is red, so
 * the list stays minimal. The allowlist is scanned like any other file: the
 * masking keeps a pattern from matching itself, a `reason` gets no pass.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  fixtureKind,
  fixtureMatches,
  isReservedHost,
  isReservedIpv4,
  isVersionContext,
  normaliseFixtureLine,
} from './public-fixtures.ts';
import type { FixtureKind } from './public-fixtures.ts';
import { isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'private';
export const PRIVATE_ALLOWLIST = 'private-allowlist.json';
const GENERIC_USERS = new Set([
  'default',
  'me',
  'name',
  'public',
  'runner',
  'someone',
  'user',
  'username',
  'you',
]);
/** `/Users/<name>`, `/home/<name>`, `C:\Users\<name>`, also JSON-escaped (`\/`, `\\`). */
const HOME_PATTERN =
  /(?<![\w~$.])(?:\\?\/(?:Users|home)\\?\/|[A-Za-z]:\\{1,2}Users\\{1,2})([\w.-]+)/g;
/** The root user's home directory, also JSON-escaped. */
const ROOT_HOME_PATTERN = /(?<![\w~$.])\\?\/root(?:\\?\/|$)/g;
const MAIL_PATTERN =
  /(?<![\w.%+-])([\w.%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![\w-])/g;
/**
 * Four octets, not after a `v` that starts a word (`v1.2.3.4`, a version)
 * and not before a pre-release tag (`1.2.3.4-beta`).
 */
const IP_PATTERN =
  /(?<![\d.])(?<!(?<!\w)[vV])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d]|\.\d|-(?:alpha|beta|rc|pre)(?![A-Za-z]))/g;
const EXAMPLE_DOMAIN =
  /(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|localhost)$/i;
const ALLOWED_IP =
  /^(?:0\.0\.0\.0|127\.\d+\.\d+\.\d+|255\.255\.255\.255|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/;
/** RFC 1918, link-local and CGNAT: an address plan, no one's private data. */
const INTERNAL_IP =
  /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168|169\.254|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+$/;
/** The text before the user part of a URL: `scheme://` and maybe `user:`. */
const URL_USER = /:\/\/[^\s/?#@]*$/;
const MAX_BYTES = 2_000_000;
const MIN_REASON_WORDS = 3;
/** An allowlist path of wildcards, slashes and dots only: it would allow a pattern repo-wide. */
const EVERY_FILE = /^[*/.]+$/;
/** Plain characters and backslash escapes of punctuation; `.` and `/` only escaped. */
const MASKED_LITERAL = /^(?:[^\\.*+?^${}()|[\]/\s]|\\[^A-Za-z0-9\s])+$/;

export async function checkPrivate(
  root: string,
  options: PrivateOptions,
): Promise<RuleResult> {
  const names = options.names ?? [];
  const allowInternalRanges = options.allowInternalRanges === true;
  const fixtureGlobs = (options.publicFixtures ?? []).map(
    (glob) => new Bun.Glob(glob),
  );
  const files = await repoFiles(root);
  const allowlist = await readAllowlist(root);
  const used = new Set<AllowEntry>();
  const scanned = await Promise.all(
    files.map(async (file) => {
      const inPath = lineMatches(file, names, {
        allowInternalRanges,
      }).map((found) => ({
        ...found,
        file,
        message: `in the file path: ${found.message}`,
      }));
      const bytes = await readFile(join(root, file));
      if (bytes.length > MAX_BYTES || bytes.includes(0)) return inPath;
      const fixture = fixtureGlobs.some((glob) => glob.match(file))
        ? fixtureKind(file)
        : undefined;
      const mode: ScanMode =
        fixture === undefined
          ? { allowInternalRanges }
          : { allowInternalRanges, fixture };
      return [
        ...inPath,
        ...fileMatches(file, bytes.toString('utf8'), names, mode),
      ];
    }),
  );
  const findings = scanned
    .flat()
    .filter((found) => {
      const entry = allowlist.entries.find((candidate) =>
        allows(candidate, found),
      );
      if (entry !== undefined) used.add(entry);
      return entry === undefined;
    })
    .map(({ file, line, message }) => ({
      file,
      ...(line === undefined ? {} : { line }),
      message,
    }));
  const unused = allowlist.entries
    .filter((entry) => !used.has(entry))
    .map((entry) => ({
      file: PRIVATE_ALLOWLIST,
      message: `entry ${entry.index} allows nothing in ${entry.path}; remove it`,
    }));
  const notices =
    options.names === undefined
      ? ['no private names list (secret or local file): names not checked']
      : [];
  return {
    rule: RULE,
    findings: [...allowlist.findings, ...unused, ...findings],
    notices,
  };
}

export function privateFindings(
  file: string,
  text: string,
  names: readonly string[],
  mode: ScanMode = { allowInternalRanges: false },
): Finding[] {
  return fileMatches(file, text, names, mode).map(({ line, message }) => ({
    file,
    ...(line === undefined ? {} : { line }),
    message,
  }));
}

function fileMatches(
  file: string,
  text: string,
  names: readonly string[],
  mode: ScanMode,
): Match[] {
  const found: Match[] = [];
  for (const [index, line] of text.split('\n').entries())
    for (const match of lineMatches(line, names, mode))
      found.push({ ...match, file, line: index + 1 });
  return found;
}

function allows(entry: AllowEntry, found: Match): boolean {
  return (
    found.text !== undefined &&
    entry.glob.match(found.file) &&
    entry.literal === found.text
  );
}

function lineMatches(
  line: string,
  names: readonly string[],
  mode: ScanMode,
): Omit<Match, 'file'>[] {
  const found: Omit<Match, 'file'>[] = [];
  for (const match of line.matchAll(HOME_PATTERN)) {
    if (!GENERIC_USERS.has((match[1] ?? '').toLowerCase()))
      found.push({
        message: `home-directory path: ${match[0]}`,
        text: match[0],
      });
  }
  for (const match of line.matchAll(ROOT_HOME_PATTERN)) {
    found.push({ message: `home-directory path: ${match[0]}`, text: match[0] });
  }
  const text = mode.fixture === undefined ? line : normaliseFixtureLine(line);
  found.push(...mailMatches(text, mode), ...ipMatches(text, mode));
  if (mode.fixture !== undefined)
    found.push(...fixtureMatches(text, mode.fixture));
  for (const [index, name] of names.entries()) {
    if (namePattern(name).test(line))
      found.push({
        message: `private name #${index + 1} from the private names list`,
      });
  }
  return found;
}

/**
 * E-mail addresses. In a public fixture the domain must be a reserved one,
 * `git@` included, and the user part of a URL is left to its host check.
 */
function mailMatches(line: string, mode: ScanMode): Omit<Match, 'file'>[] {
  const found: Omit<Match, 'file'>[] = [];
  for (const match of line.matchAll(MAIL_PATTERN)) {
    const domain = match[2] ?? '';
    const allowed =
      mode.fixture === undefined
        ? match[1] === 'git' || EXAMPLE_DOMAIN.test(domain)
        : isReservedHost(domain) || URL_USER.test(line.slice(0, match.index));
    if (!allowed)
      found.push({ message: `e-mail address: ${match[0]}`, text: match[0] });
  }
  return found;
}

/** IPv4 addresses; in a public fixture only the documentation ranges and loopback pass. */
function ipMatches(line: string, mode: ScanMode): Omit<Match, 'file'>[] {
  const found: Omit<Match, 'file'>[] = [];
  for (const match of line.matchAll(IP_PATTERN)) {
    const ip = match[0];
    const octets = match.slice(1, 5).map(Number);
    if (
      octets.some((octet) => octet > 255) ||
      (mode.fixture !== undefined && isVersionContext(line, match.index))
    )
      continue;
    const allowed =
      mode.fixture === undefined
        ? ALLOWED_IP.test(ip) ||
          (mode.allowInternalRanges && INTERNAL_IP.test(ip))
        : isReservedIpv4(ip);
    if (!allowed) found.push({ message: `IP address: ${ip}`, text: ip });
  }
  return found;
}

/** The allowlist entries, numbered from 1, and the problems of the file. */
async function readAllowlist(root: string): Promise<Allowlist> {
  let text: string;
  try {
    text = await readFile(join(root, PRIVATE_ALLOWLIST), 'utf8');
  } catch {
    return { entries: [], findings: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed))
    return {
      entries: [],
      findings: [
        {
          file: PRIVATE_ALLOWLIST,
          message: 'not a JSON list of { path, pattern, reason } entries',
        },
      ],
    };
  const entries: AllowEntry[] = [];
  const findings: Finding[] = [];
  for (const [offset, item] of parsed.entries()) {
    const index = offset + 1;
    const path = isRecord(item) ? item.path : undefined;
    const pattern = isRecord(item) ? item.pattern : undefined;
    const reason = isRecord(item) ? item.reason : undefined;
    if (
      typeof path !== 'string' ||
      typeof pattern !== 'string' ||
      typeof reason !== 'string' ||
      [path, pattern, reason].some((value) => value.trim() === '')
    ) {
      findings.push({
        file: PRIVATE_ALLOWLIST,
        message: `entry ${index} needs a path, a pattern and a reason`,
      });
      continue;
    }
    if (reason.trim().split(/\s+/).length < MIN_REASON_WORDS) {
      findings.push({
        file: PRIVATE_ALLOWLIST,
        message: `entry ${index} needs a reason of ${MIN_REASON_WORDS} words or more: say why the match is public`,
      });
      continue;
    }
    if (EVERY_FILE.test(path)) {
      findings.push({
        file: PRIVATE_ALLOWLIST,
        message: `entry ${index} path matches every file: name a file or a directory`,
      });
      continue;
    }
    if (MASKED_LITERAL.test(pattern))
      entries.push({
        index,
        path,
        glob: new Bun.Glob(path),
        literal: pattern.replaceAll(/\\(.)/g, '$1'),
      });
    else
      findings.push({
        file: PRIVATE_ALLOWLIST,
        message: `entry ${index} is no masked literal: escape every . and /, no wildcards`,
      });
  }
  return { entries, findings };
}

function namePattern(name: string): RegExp {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(String.raw`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i');
}

/** The private names: from the environment in CI, from a file outside the repo locally. */
export async function privateNames(
  env: Record<string, string | undefined>,
): Promise<string[] | undefined> {
  const inline = env.LOOPFACTORY_PRIVATE_NAMES;
  if (inline !== undefined && inline.trim() !== '') return parseNames(inline);
  const path =
    env.LOOPFACTORY_PRIVATE_NAMES_FILE ??
    join(homedir(), '.config', 'loopfactory', 'private-names.txt');
  try {
    return parseNames(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function parseNames(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

interface PrivateOptions {
  /** The private names list; `undefined` when none is available. */
  readonly names: readonly string[] | undefined;
  /** Let RFC 1918, link-local and CGNAT addresses pass (`private.allowInternalRanges`). */
  readonly allowInternalRanges?: boolean;
  /** Globs of the files held to the documentation allow-list (`publicFixtures`). */
  readonly publicFixtures?: readonly string[];
}

/** How a file is scanned: the internal-ranges switch, and whether it is a public fixture. */
interface ScanMode {
  readonly allowInternalRanges: boolean;
  readonly fixture?: FixtureKind;
}

/** A found private text; `text` is what an allowlist pattern is matched against (none for a name). */
interface Match {
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  readonly text?: string;
}

interface Allowlist {
  readonly entries: readonly AllowEntry[];
  readonly findings: readonly Finding[];
}

interface AllowEntry {
  readonly index: number;
  readonly path: string;
  /** `path` as a glob; a plain file path matches only itself. */
  readonly glob: Bun.Glob;
  /** The found text the entry allows, its pattern unmasked. */
  readonly literal: string;
}
