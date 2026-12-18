/**
 * The `manifest-names` rule (ADR 0014, core rule 10 of
 * docs/guides/wasm-app-architecture.md): every subject, bucket, stream,
 * outgoing host and platform capability an app names in its code is in its
 * `app.toml`, and every one `app.toml` names is in the code. Shipped once
 * here instead of as a test in every app.
 *
 * An app is a directory with `app.toml` and `Cargo.toml`; its code is the
 * production Rust of the crates built into it (`rust-apps.ts`), with
 * `#[cfg(test)]` items aside. The names are read from its constants, by
 * the constant's name, whatever their type:
 *
 * | Constant | `app.toml` |
 * |---|---|
 * | `…_SUBJECT`, `…_SUBJECTS` | a `[[call]]` `subject`, or `lf.cap.<capability>.…` of a `platform` capability |
 * | `…_BUCKET`, `…_BUCKETS` | `[capabilities] keyvalue` `buckets` (`keyvalue = true` takes any) |
 * | `…_STREAM`, `…_STREAMS` | `[capabilities] messaging` `streams` (`messaging = true` takes any) |
 * | `…_HOST`, `…_HOSTS` | `[network] outbound` (a `*.` entry matches one label; no port is 443), or `public` |
 * | `…_CAPABILITY`, `CAPABILITIES` | `[capabilities] platform` |
 *
 * A subject constant is a subject the app sends to. One it serves, or
 * publishes into a stream of its own, is named otherwise (`…_TOPIC`):
 * `app.toml` version 1 has no section for it.
 *
 * A value is a string literal, a list of them, another constant (in the
 * same file, else the only one of that name in the app), or an enum's
 * variants (`Kind::Audit`, `Kind::ALL`, `[Kind::A, Kind::B]`), read
 * through the enum's `as_str` match (`Self::A => "a"`). A value the rule
 * cannot read is a finding: name the strings plainly. Only a constant of a
 * number, `bool`, `char` or `Option` type that does not read is let pass,
 * as it names nothing (`MAX_STREAMS: usize`). In the other direction, an
 * `outbound` entry, a bucket, a stream, a `[[call]]` subject and a
 * `platform` capability with no constant are findings; `public` hosts are
 * where the app is served, which the code need not name.
 *
 * A name written inline, not as a constant, is not seen. The schema of
 * `app.toml` is `lf-manifest check`'s; this rule reads what it needs and
 * leaves a malformed entry to it. It fails at every `check.lint` level.
 */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { rustApps } from './rust-apps.ts';
import type { RustApp } from './rust-apps.ts';
import {
  blank,
  cfgTestRanges,
  closingBracket,
  lineAt,
  rustViews,
  stringValue,
} from './rust-source.ts';
import { isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'manifest-names';
const MANIFEST = 'app.toml';
/** How deep one constant may lead to another before the rule gives up. */
const MAX_DEPTH = 8;

/** How a constant of each kind is named, for a finding. */
const CONSTANT_NAMES = {
  subject: '_SUBJECT or _SUBJECTS',
  bucket: '_BUCKET or _BUCKETS',
  stream: '_STREAM or _STREAMS',
  host: '_HOST or _HOSTS',
  capability: '_CAPABILITY or _CAPABILITIES',
} satisfies Record<Kind, string>;

const KINDS: readonly (readonly [Kind, RegExp])[] = [
  ['subject', /(?:^|_)SUBJECTS?$/u],
  ['bucket', /(?:^|_)BUCKETS?$/u],
  ['stream', /(?:^|_)STREAMS?$/u],
  ['host', /(?:^|_)HOSTS?$/u],
  ['capability', /(?:^|_)(?:CAPABILITY|CAPABILITIES)$/u],
];

export async function checkManifestNames(
  root: string,
  files?: readonly string[],
): Promise<RuleResult> {
  const listed = files ?? (await repoFiles(root));
  const apps = await rustApps(root, listed);
  const findings = (
    await Promise.all(apps.map(async (app) => appFindings(root, app)))
  ).flat();
  return { rule: RULE, findings, notices: [] };
}

/** The findings of one app: its constants against its `app.toml`. */
async function appFindings(root: string, app: RustApp): Promise<Finding[]> {
  const manifestFile = posix.join(app.dir, MANIFEST);
  const manifestText = await readFile(join(root, manifestFile), 'utf8');
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(manifestText);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [{ file: manifestFile, message: `does not parse: ${reason}` }];
  }
  const sources = await Promise.all(
    app.sources.map(async (file) =>
      source(file, await readFile(join(root, file), 'utf8')),
    ),
  );
  const code = codeNames(sources);
  return compare(code, manifestOf(parsed), manifestFile, manifestText);
}

function source(file: string, text: string): Source {
  const views = rustViews(text);
  const tests = cfgTestRanges(views.masked);
  return {
    file,
    code: blank(views.code, tests),
    masked: blank(views.masked, tests),
  };
}

const ITEM = /\b(?:const|static)\s+(?:mut\s+)?([A-Za-z_]\w*)\s*:/gu;
const IMPL = /\bimpl\s+([A-Z]\w*)\s*\{/gu;

/** Every constant of the app with a kind in its name, read to its strings. */
function codeNames(sources: readonly Source[]): CodeNames {
  const impls = sources.flatMap((at) => implBlocks(at));
  const constants = sources.flatMap((at) => constantsOf(at, impls));
  const names: CodeName[] = [];
  const findings: Finding[] = [];
  for (const constant of constants) {
    const kind = KINDS.find(([, pattern]) => pattern.test(constant.name))?.[0];
    if (kind === undefined) continue;
    const { file } = constant.source;
    const line = lineAt(constant.source.code, constant.index);
    const values = resolve(
      constant.value,
      constant.owner,
      { constants, impls },
      0,
      constant.source,
    );
    if (values === undefined) {
      if (noNames(constant.type)) continue;
      findings.push({
        file,
        line,
        message: `${constant.name}: its value cannot be read as names; write a string literal, a list of them, or an enum's variants with an as_str match, so that it can be held against app.toml`,
      });
    } else
      for (const value of values)
        names.push({ kind, value, constant: constant.name, file, line });
  }
  return { names, findings };
}

function implBlocks(at: Source): ImplBlock[] {
  return [...at.masked.matchAll(IMPL)].map((match) => {
    const open = match.index + match[0].length - 1;
    return {
      type: match[1] ?? '',
      source: at,
      start: open,
      end: closingBracket(at.masked, open),
    };
  });
}

function constantsOf(at: Source, impls: readonly ImplBlock[]): Constant[] {
  const constants: Constant[] = [];
  for (const match of at.masked.matchAll(ITEM)) {
    const afterColon = match.index + match[0].length;
    const equals = depthZero(at.masked, afterColon, '=', ';{');
    if (equals === undefined) continue;
    const end = depthZero(at.masked, equals + 1, ';', '');
    if (end === undefined) continue;
    const owner = impls.find(
      (block) =>
        block.source === at &&
        block.start < match.index &&
        match.index < block.end,
    )?.type;
    constants.push({
      name: match[1] ?? '',
      source: at,
      index: match.index,
      type: at.masked.slice(afterColon, equals).trim(),
      value: at.code.slice(equals + 1, end).trim(),
      owner,
    });
  }
  return constants;
}

/**
 * The index of the first `wanted` at bracket depth 0 from `from`;
 * undefined at a character of `stops` at depth 0 or past a closing bracket
 * of the outer level (a const generic parameter is no item).
 */
function depthZero(
  masked: string,
  from: number,
  wanted: string,
  stops: string,
): number | undefined {
  let depth = 0;
  for (let at = from; at < masked.length; at += 1) {
    const char = masked[at] ?? '';
    if (depth === 0 && char === wanted && masked[at + 1] !== '>') return at;
    if (depth === 0 && stops.includes(char)) return undefined;
    if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) {
      depth -= 1;
      if (depth < 0) return undefined;
    }
  }
  return undefined;
}

/** The strings an expression stands for; undefined when it is not one the rule reads. */
function resolve(
  expression: string,
  self: string | undefined,
  scope: Scope,
  depth: number,
  from: Source,
): string[] | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const value = expression.trim().replace(/^&/u, '').trim();
  const literal = stringValue(value);
  if (literal !== undefined) return [literal];
  if (value.startsWith('[') && value.endsWith(']')) {
    const items = splitTopLevel(value.slice(1, -1));
    const resolved = items.map((item) =>
      resolve(item, self, scope, depth + 1, from),
    );
    return resolved.every((item) => item !== undefined)
      ? resolved.flat()
      : undefined;
  }
  const path = /^(?:[a-z_]\w*::)*([A-Za-z_]\w*)(?:::([A-Za-z_]\w*))?$/u.exec(
    value,
  );
  if (path === null) return undefined;
  const [, head, tail] = path;
  if (head === undefined) return undefined;
  if (tail === undefined) {
    const constant = freeConstant(head, from, scope.constants);
    return constant === undefined
      ? undefined
      : resolve(constant.value, undefined, scope, depth + 1, constant.source);
  }
  const type = head === 'Self' ? self : head;
  if (type === undefined) return undefined;
  const constant = scope.constants.find(
    (item) => item.name === tail && item.owner === type,
  );
  if (constant !== undefined)
    return resolve(constant.value, type, scope, depth + 1, constant.source);
  const name = variantName(type, tail, scope.impls);
  return name === undefined ? undefined : [name];
}

/**
 * A constant outside any `impl` by name: the one in `from`'s file, else
 * the only one in the app. Two of that name in the file (in two inline
 * modules) or none in it and two elsewhere: undefined, so unreadable.
 */
function freeConstant(
  name: string,
  from: Source,
  constants: readonly Constant[],
): Constant | undefined {
  const named = constants.filter(
    (item) => item.name === name && item.owner === undefined,
  );
  const local = named.filter((item) => item.source === from);
  const candidates = local.length > 0 ? local : named;
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** A number, `bool`, `char` or `Option`: a type that names nothing, so an unread value of it is no finding. */
function noNames(type: string): boolean {
  return /^(?:[iu](?:8|16|32|64|128|size)|f32|f64|bool|char|Option\s*<[\s\S]*>)$/u.test(
    type.trim(),
  );
}

/** The string `as_str` gives a variant, from the match arms in the type's `impl` blocks. */
function variantName(
  type: string,
  variant: string,
  impls: readonly ImplBlock[],
): string | undefined {
  for (const block of impls.filter((item) => item.type === type)) {
    const body = block.source.masked.slice(block.start, block.end);
    const method = /\bfn\s+as_str\s*\(/u.exec(body);
    if (method === null) continue;
    const open = body.indexOf('{', method.index);
    if (open === -1) continue;
    const close = closingBracket(body, open);
    const arms = block.source.code.slice(
      block.start + open,
      block.start + close,
    );
    const arm = new RegExp(
      `(?:Self|${type})::${variant}\\s*=>\\s*("(?:[^"\\\\]|\\\\.)*")`,
      'u',
    ).exec(arms);
    const literal = arm?.[1];
    if (literal !== undefined) return stringValue(literal);
  }
  return undefined;
}

/** The items of a comma list, split at depth 0 outside strings; an empty last item goes. */
function splitTopLevel(list: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let inString = false;
  let current = '';
  for (let at = 0; at < list.length; at += 1) {
    const char = list[at] ?? '';
    if (inString) {
      if (char === '\\') {
        current += char + (list[at + 1] ?? '');
        at += 1;
        continue;
      }
      if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) {
      items.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim() !== '') items.push(current);
  return items.map((item) => item.trim());
}

/** The names of a parsed `app.toml`; a part of another shape counts as empty. */
function manifestOf(value: unknown): Manifest {
  const manifest = isRecord(value) ? value : {};
  const network = isRecord(manifest.network) ? manifest.network : {};
  const capabilities = isRecord(manifest.capabilities)
    ? manifest.capabilities
    : {};
  const calls = Array.isArray(manifest.call) ? manifest.call : [];
  return {
    subjects: calls.flatMap((call: unknown) =>
      isRecord(call) && typeof call.subject === 'string' ? [call.subject] : [],
    ),
    buckets: owned(capabilities.keyvalue, 'buckets'),
    streams: owned(capabilities.messaging, 'streams'),
    outbound: strings(network.outbound),
    public: strings(network.public),
    platform: strings(capabilities.platform),
  };
}

function owned(value: unknown, key: string): readonly string[] | true {
  if (value === true) return true;
  return isRecord(value) ? strings(value[key]) : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** Code against manifest, both ways. */
function compare(
  code: CodeNames,
  manifest: Manifest,
  file: string,
  text: string,
): Finding[] {
  const findings: Finding[] = [...code.findings];
  for (const name of code.names) {
    const why = undeclared(name, manifest);
    if (why !== undefined)
      findings.push({
        file: name.file,
        line: name.line,
        message: `${name.constant} names the ${name.kind} "${name.value}", which ${why} in ${file}; every name the app uses is in app.toml (ADR 0014 rule 10)`,
      });
  }
  const ofKind = (kind: Kind): string[] =>
    code.names.filter((name) => name.kind === kind).map((name) => name.value);
  const unused = (
    section: string,
    kind: Kind,
    values: readonly string[],
    used: (value: string, names: readonly string[]) => boolean,
  ): void => {
    const names = ofKind(kind);
    for (const value of values)
      if (!used(value, names))
        findings.push({
          file,
          ...lineOfValue(text, value),
          message: `${section} names "${value}", which no constant of the app's code names; name it in a constant whose name ends in ${CONSTANT_NAMES[kind]}, or remove it from app.toml`,
        });
  };
  const listed = (value: string, names: readonly string[]): boolean =>
    names.includes(value);
  unused('[[call]] subject', 'subject', manifest.subjects, listed);
  if (manifest.buckets !== true)
    unused('keyvalue buckets', 'bucket', manifest.buckets, listed);
  if (manifest.streams !== true)
    unused('messaging streams', 'stream', manifest.streams, listed);
  unused('network outbound', 'host', manifest.outbound, (entry, hosts) =>
    hosts.some((host) => host === entry || hostMatches(entry, host)),
  );
  unused('platform', 'capability', manifest.platform, listed);
  return findings;
}

/** Undefined when the manifest declares the name; else why not. */
function undeclared(name: CodeName, manifest: Manifest): string | undefined {
  return UNDECLARED[name.kind](name.value, manifest);
}

/** Per kind: undefined when the manifest declares a value, else why not. */
const UNDECLARED = {
  subject: (value, manifest) => {
    if (manifest.subjects.includes(value)) return undefined;
    const platform = /^lf\.cap\.([^.]+)\./u.exec(value)?.[1];
    return platform !== undefined && manifest.platform.includes(platform)
      ? undefined
      : 'is no [[call]] subject and no subject of a platform capability';
  },
  bucket: (value, manifest) =>
    manifest.buckets === true || manifest.buckets.includes(value)
      ? undefined
      : 'is not under [capabilities] keyvalue buckets',
  stream: (value, manifest) =>
    manifest.streams === true || manifest.streams.includes(value)
      ? undefined
      : 'is not under [capabilities] messaging streams',
  host: (value, manifest) =>
    manifest.public.includes(value) ||
    manifest.outbound.some((entry) => hostMatches(entry, value))
      ? undefined
      : 'is not under [network] outbound',
  capability: (value, manifest) =>
    manifest.platform.includes(value)
      ? undefined
      : 'is not under [capabilities] platform',
} satisfies Record<
  Kind,
  (value: string, manifest: Manifest) => string | undefined
>;

/** Whether an `outbound` entry (`host`, `host:port`, `*.domain`) lets the app reach `host` (`host` or `host:port`). */
export function hostMatches(entry: string, host: string): boolean {
  const [entryHost = '', entryPort = '443'] = entry.toLowerCase().split(':');
  const [codeHost = '', codePort = '443'] = host.toLowerCase().split(':');
  if (codePort !== entryPort) return false;
  if (entryHost.startsWith('*.')) {
    const domain = entryHost.slice(2);
    const label = codeHost.slice(0, -domain.length - 1);
    return (
      codeHost === entryHost ||
      (codeHost.endsWith(`.${domain}`) && label !== '' && !label.includes('.'))
    );
  }
  return codeHost === entryHost;
}

/** The line of the first quoted occurrence of a value in the manifest, as a finding's `line`. */
function lineOfValue(text: string, value: string): { line?: number } {
  const at = text.indexOf(`"${value}"`);
  return at === -1 ? {} : { line: lineAt(text, at) };
}

interface CodeNames {
  readonly names: readonly CodeName[];
  readonly findings: readonly Finding[];
}

interface CodeName {
  readonly kind: Kind;
  readonly value: string;
  readonly constant: string;
  readonly file: string;
  readonly line: number;
}

type Kind = 'subject' | 'bucket' | 'stream' | 'host' | 'capability';

interface Scope {
  readonly constants: readonly Constant[];
  readonly impls: readonly ImplBlock[];
}

interface Constant {
  readonly name: string;
  readonly source: Source;
  readonly index: number;
  /** The declared type. */
  readonly type: string;
  /** The value's expression, comments blanked. */
  readonly value: string;
  /** The type whose `impl` block holds it, for `Self`. */
  readonly owner: string | undefined;
}

interface ImplBlock {
  readonly type: string;
  readonly source: Source;
  readonly start: number;
  readonly end: number;
}

interface Source {
  readonly file: string;
  /** The text with comments and `#[cfg(test)]` items blanked. */
  readonly code: string;
  /** The same with literal contents blanked too. */
  readonly masked: string;
}

interface Manifest {
  readonly subjects: readonly string[];
  /** `true`: any bucket. */
  readonly buckets: readonly string[] | true;
  readonly streams: readonly string[] | true;
  readonly outbound: readonly string[];
  readonly public: readonly string[];
  readonly platform: readonly string[];
}
