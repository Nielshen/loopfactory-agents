/**
 * Public fixtures (task H17, lesson `docs/lessons/2026-12-18-fixture-scan-allow-list.md`): in a
 * repo whose data boundary is public, the files of `publicFixtures` in `harness.config.ts` name
 * only the hosts and addresses reserved for documentation. It is an allow-list, because a
 * deny-list of top-level domains missed `.internal`, `.svc`, `.local`, unlisted generic domains
 * and IPv6:
 *
 * - a host name is `localhost` or under `example.com`, `example.org`, `example.net`, `.example`,
 *   `.test`, `.invalid` or `.localhost` (RFC 2606, RFC 6761);
 * - an IPv4 address is in 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (RFC 5737) or
 *   127.0.0.0/8;
 * - an IPv6 address is in 2001:db8::/32 (RFC 3849) or `::1`.
 *
 * Anything else is a finding of the `private` rule, which runs this scan on those files, and an
 * entry of `private-allowlist.json` (which needs a reason) allows one.
 *
 * Telling a host from what only looks like one:
 *
 * - A line is read as a client would: `\/` is `/`, and `%XX` escapes are decoded once, so
 *   `https:\/\/db.internal` and `https%3A%2F%2Fdb%2Einternal` are found.
 * - In a URL (`scheme://host`, or `//host` with a dot after the start of the line, a space, a
 *   quote, `=` or `(`) the host is always a host, in every kind of file; so is the domain of an
 *   e-mail address (the `private` rule's mail check).
 * - A bare name is a run of two or more dot-separated labels whose last label starts with a
 *   letter and has two characters or more, standing on its own: not after a letter, digit,
 *   `_`, `.`, `@`, `/`, `\`, `$`, `*` or `-`, not before a letter, digit, `_`, `-`, a further
 *   label or `(`. So a path segment (`src/index.ts`), a method call (`path.join(`), `e.g.` and a
 *   number (`1.5em`) are not hosts. A `*.` (`*.svc.cluster.local`) or one leading `.` after the
 *   start of the line, a space, a quote, `,`, `=`, `:` or `[` (`NO_PROXY=.corp.internal`) belongs
 *   to the name; `.env.local` and the like are dotfiles.
 * - Labels may hold any letter: a name with a label outside ASCII (`пример.рф`) is never
 *   reserved. In a URL `。`, `．` and `｡` separate labels too.
 * - A name whose last label is a file extension (`index.ts`, `package.json`, `notes.md`) is a
 *   file name. A real host under such a top-level domain (`.sh`, `.md`, `.rs`, `.zip`) is
 *   therefore found only in a URL or an e-mail address.
 * - Template expressions (`${{ github.event.number }}`, `{{ .Values.host }}`, `${a.b}`) are
 *   code, not text, and are skipped.
 * - In a URL with the `docker` scheme a name without a dot is an image (`docker://alpine:3`), as
 *   Docker itself reads it, and `image@sha256:` holds a digest, not a user.
 * - In a code file (`.ts`, `.rs` and the like, also `.ts.fixture`) property chains
 *   (`options.names`, `process.env.HOME`) are common, so a bare name counts only inside a string
 *   literal on its line and only in lower case; a line comment is skipped. A host in a comment
 *   or a multi-line string of a code fixture is found only in a URL. In a text fixture a name
 *   of any case counts (`Host: DB.Internal`).
 * - A semantic version has three parts and is never an IPv4 address. A four-part one is no IP
 *   after a `v` (`v1.2.3.4`) or before a pre-release tag (`1.2.3.4-beta`); in a fixture also
 *   right after a package name and a range operator (`pkg==1.2.3.x`, `pkg^1.2.3.x`) or as the
 *   value of a `version` key (`"version": "1.2.3.x"`, `node-version: 1.2.3.x`). An operator
 *   after a space (`[[ $ip == 1.2.3.x ]]`) or another key (`conversion: 1.2.3.x`) is no version.
 * - An IPv6 address has either `::` or eight groups, and a digit or at least two groups with
 *   one of three hex letters or more (`dead:beef::cafe`); so a time (`12:34:56`), a MAC address
 *   (six groups) and a Rust path (`de::Error`) are not addresses. It may follow a colon after a
 *   letter (`ip:fd00::1`).
 *
 * The scan catches a real host written down carelessly; deliberate obfuscation (a name built
 * from parts, an encoding it does not decode) is the reviewer's job.
 */

const RESERVED_NAMES = [
  'example.com',
  'example.org',
  'example.net',
  'example',
  'test',
  'invalid',
  'localhost',
];
const RESERVED_IPV4 =
  /^(?:127\.\d+\.\d+\.\d+|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/;
/** Last labels that make a dotted name a file name. */
const FILE_EXTENSIONS = new Set(
  [
    'ts tsx mts cts js jsx mjs cjs vue svelte astro map',
    'json jsonc json5 jsonl ndjson yaml yml toml ini cfg conf env properties xml plist',
    'md mdx markdown txt rst adoc tex csv tsv log lock snap diff patch',
    'html htm css scss sass less svg png jpg jpeg gif webp avif ico pdf woff woff2 ttf',
    'wasm wat wit rs go py rb java kt kts swift cpp hpp cs php lua zig',
    'sh bash zsh fish ps1 bat cmd sql graphql gql proto prisma tf tfvars hcl nix',
    'tar gz tgz zip bz2 xz zst bin exe dll so dylib out git',
    'mp3 mp4 m4a mov webm ogg wav sha1 sha256 sha512 sum',
    'pem crt cer key pub sig asc gpg der csr p12 pfx jwk',
    'tpl tmpl j2 hbs ejs mustache bak tmp orig old sample',
  ]
    .join(' ')
    .split(' '),
);
/** Files whose bare names count only inside a string literal. */
const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|rs|go|py|rb|java|kt|swift|c|h|cc|cpp|hpp|cs|php|lua|zig)(?:\.(?:fixture|snap|tmpl|tpl|in|orig|bak))?$/;
/**
 * The scheme and host of `scheme://[user@]host`; an IPv6 literal (`[`) is
 * left to the IPv6 scan, and `@sha256:` is a digest, not a user part.
 */
const URL_HOST =
  /(?:\b([A-Za-z][\w+.-]*):|(?<=^|[\s"'`=(]))\/\/(?:[^\s/?#@'"`<>]*@(?!sha\d+:))?([^\s/?#:'"`<>()[\]{}\\,;|]*)/g;
/**
 * Dot-separated labels on their own, a `*.` or one leading `.` in front (see
 * the head comment): any case in a text fixture, lower case in code.
 */
const BARE_HOST = {
  text: /(?<![\p{L}\p{N}_.@/\\$*-])(?:\*\.|(?<=^|[\s"'`,=:[])\.)?(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}](?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_-]|\()/gu,
  code: /(?<![\p{L}\p{N}_.@/\\$*-])(?:\*\.|(?<=^|[\s"'`,=:[])\.)?(?:[\p{Ll}\p{Lo}\p{N}](?:[\p{Ll}\p{Lo}\p{N}-]*[\p{Ll}\p{Lo}\p{N}])?\.)+[\p{Ll}\p{Lo}][\p{Ll}\p{Lo}\p{N}-]*[\p{Ll}\p{Lo}\p{N}](?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_-]|\()/gu,
};
const HOST_CHARS = /^(?:\*\.)?[\p{L}\p{N}.。．｡-]+$/u;
/** Full stops other than `.` that a browser reads as one in a host. */
const OTHER_STOPS = /[。．｡]/g;
const DOTFILE = /^\.env\./i;
/** A run of `%XX` escapes. */
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;
const IPV4_SHAPE = /^\d+(?:\.\d+){3}$/;
/** `${{ … }}`, `{{ … }}` and `${ … }`: template expressions, code. */
const TEMPLATE = /\$?\{\{.*?\}\}|\$\{[^}]*\}/g;
/** Colon-separated hex groups, the last one may be an IPv4 address; checked by `ipv6Groups`. */
const IPV6_CANDIDATE =
  /(?<![\w.])(?<!(?<![A-Za-z]):)[0-9A-Fa-f]{0,4}(?::(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9A-Fa-f]{0,4})){2,8}(?![\w:.])/g;
/** Four octets right after a package name and a range operator (`pkg==`): a version, not an IP. */
const RANGE_OPERATOR = /[\w.-](?:==|>=|<=|~=|\^|~)$/;
/** The text before a value of a `version` key: `"version": "`, `version = `, `node-version: `. */
const VERSION_KEY =
  /(?:^|[\s"'{,])["']?(?:[\w-]*[-_])?version["']?\s*[:=]\s*["']?$/i;
/** An IPv6 group of three hex letters or more: with two groups, an address without a digit. */
const LONG_GROUP = /(?:^|:)[0-9A-Fa-f]{3}/;
const IPV6_GROUPS = 8;
const HEX = 16;
const DOC_PREFIX = [0x20_01, 0x0d_b8];

/** Whether a file matched by the fixture globs is code (bare names only in strings) or text. */
export function fixtureKind(file: string): FixtureKind {
  return CODE_FILE.test(file) ? 'code' : 'text';
}

/** An IPv4 address of the documentation ranges or loopback. */
export function isReservedIpv4(address: string): boolean {
  return RESERVED_IPV4.test(address);
}

/**
 * A fixture line as a client reads it: `\/` is `/`, and each run of `%XX`
 * escapes is decoded once (left as it is when it is no UTF-8).
 */
export function normaliseFixtureLine(line: string): string {
  return line.replaceAll('\\/', '/').replaceAll(PERCENT_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** Whether four octets at `index` of a fixture line are a version, not an address. */
export function isVersionContext(line: string, index: number): boolean {
  const before = line.slice(0, index);
  return RANGE_OPERATOR.test(before) || VERSION_KEY.test(before);
}

/** The host names and IPv6 addresses of one line of a fixture that are not reserved. */
export function fixtureMatches(
  line: string,
  kind: FixtureKind,
): FixtureMatch[] {
  const found = new Map<string, FixtureMatch>();
  for (const match of [
    ...urlHosts(line),
    ...bareHosts(line, kind),
    ...ipv6Addresses(line),
  ])
    if (!found.has(match.message)) found.set(match.message, match);
  return [...found.values()];
}

function urlHosts(line: string): FixtureMatch[] {
  const found: FixtureMatch[] = [];
  for (const match of line.matchAll(URL_HOST)) {
    const host = (match[2] ?? '').replace(/\.$/, '');
    const dotted = host.replaceAll(OTHER_STOPS, '.').includes('.');
    // `docker://alpine:3` names an image; Docker reads a registry host only with a dot.
    // A `//` without a scheme is a URL only with a dot: `//TODO` is a comment.
    const scheme = match[1]?.toLowerCase();
    const image = (scheme === 'docker' || scheme === undefined) && !dotted;
    if (
      !image &&
      host !== '' &&
      HOST_CHARS.test(host) &&
      !IPV4_SHAPE.test(host) &&
      !isReservedHost(host)
    )
      found.push({ message: `host name: ${host}`, text: host });
  }
  return found;
}

function bareHosts(line: string, kind: FixtureKind): FixtureMatch[] {
  const text = line.replaceAll(TEMPLATE, (expression) =>
    ' '.repeat(expression.length),
  );
  const scanned = kind === 'code' ? stringContents(text) : text;
  const found: FixtureMatch[] = [];
  for (const match of scanned.matchAll(BARE_HOST[kind])) {
    const host = match[0];
    const last = host.slice(host.lastIndexOf('.') + 1).toLowerCase();
    if (
      !FILE_EXTENSIONS.has(last) &&
      !DOTFILE.test(host) &&
      !isReservedHost(host)
    )
      found.push({ message: `host name: ${host}`, text: host });
  }
  return found;
}

/**
 * The line with everything outside its string literals blanked, so a match
 * cannot run from one literal into the next; a line comment ends the scan.
 */
export function stringContents(line: string): string {
  let out = '';
  let quote: string | undefined;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (quote === undefined) {
      if (char === '/' && line.charAt(index + 1) === '/') break;
      if (char === '"' || char === "'" || char === '`') quote = char;
      out += ' ';
    } else if (escaped) {
      escaped = false;
      out += ' ';
    } else {
      escaped = char === '\\';
      if (char === quote) quote = undefined;
      out += escaped || quote === undefined ? ' ' : char;
    }
  }
  return out;
}

/** A host name reserved for documentation; a trailing dot and the case do not matter. */
export function isReservedHost(name: string): boolean {
  const host = name
    .toLowerCase()
    .replaceAll(OTHER_STOPS, '.')
    .replace(/\.$/, '');
  return RESERVED_NAMES.some(
    (reserved) => host === reserved || host.endsWith(`.${reserved}`),
  );
}

function ipv6Addresses(line: string): FixtureMatch[] {
  const found: FixtureMatch[] = [];
  for (const match of line.matchAll(IPV6_CANDIDATE)) {
    const address = match[0];
    const named = address.split(':').filter((group) => group !== '');
    const plausible =
      /\d/.test(address) || (named.length >= 2 && LONG_GROUP.test(address));
    const groups = plausible ? ipv6Groups(address) : undefined;
    if (groups !== undefined && !isReservedIpv6(groups))
      found.push({ message: `IPv6 address: ${address}`, text: address });
  }
  return found;
}

function isReservedIpv6(groups: readonly number[]): boolean {
  const documentation =
    groups[0] === DOC_PREFIX[0] && groups[1] === DOC_PREFIX[1];
  const loopback = groups.every(
    (group, index) => group === (index === IPV6_GROUPS - 1 ? 1 : 0),
  );
  return documentation || loopback;
}

/** The eight groups of an IPv6 address, or undefined when the text is none. */
export function ipv6Groups(address: string): number[] | undefined {
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  const parts = halves.map((half) => (half === '' ? [] : half.split(':')));
  const groups = parts.map((part) => part.flatMap(groupValues));
  if (groups.some((half) => half.some((value) => Number.isNaN(value))))
    return undefined;
  const [head = [], tail = []] = groups;
  const missing = IPV6_GROUPS - head.length - tail.length;
  if (halves.length === 1)
    return missing === 0 && !hasInnerIpv4(parts) ? head : undefined;
  if (missing < 1 || hasInnerIpv4(parts)) return undefined;
  return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

/** An embedded IPv4 address may only be the very last part of the address. */
function hasInnerIpv4(parts: readonly (readonly string[])[]): boolean {
  const last = parts.at(-1) ?? [];
  const withDots = parts.flat().filter((part) => part.includes('.'));
  return (
    withDots.length > 1 ||
    (withDots.length === 1 && !(last.at(-1)?.includes('.') ?? false))
  );
}

/** One group's value, or two for an embedded IPv4 address; NaN for a bad group. */
function groupValues(part: string): number[] {
  if (/^[0-9A-Fa-f]{1,4}$/.test(part)) return [Number.parseInt(part, HEX)];
  const octets = part.split('.').map(Number);
  if (
    !IPV4_SHAPE.test(part) ||
    octets.some((octet) => octet > 255) ||
    octets.length !== 4
  )
    return [Number.NaN];
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return [a * 256 + b, c * 256 + d];
}

export type FixtureKind = 'code' | 'text';

/** A found host or address: the message and the text an allowlist entry matches. */
interface FixtureMatch {
  readonly message: string;
  readonly text: string;
}
