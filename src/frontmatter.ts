/**
 * The YAML frontmatter of a skill, agent or command file, read the way
 * Claude Code reads it: when the YAML does not parse, it retries with each
 * top-level `key: value` line quoted whose value does not parse on its own
 * (an unquoted `: ` in a description is the usual cause), and uses what
 * that retry gives.
 *
 * Where Claude Code's reading is not certain, this reader gives no values,
 * so a caller treats the file as changed: a key twice in one mapping (Bun
 * keeps the last one, other parsers refuse), and a repair Claude Code
 * refuses or may refuse (an inline `#` in a value to quote, an anchor or
 * alias, a frontmatter over 4,096 characters or nested deeper than
 * `MAX_INDENT`, more than `MAX_QUOTED` lines to quote).
 */
import { isRecord } from './check/shared.ts';

const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const PLAIN_LINE = /^([A-Za-z_-]+):[ \t]+(\S.*)$/;
const KEY_LINE =
  /^( *)(- +)?([^\s#'"\-?:][^:#]*?|"[^"]*"|'[^']*'):(?:[ \t]+(\S.*))?$/;
const ANCHOR_OR_ALIAS = /(?:^|[\s[{,:-])[&*][^\s,\]}]/m;
const MAX_LENGTH = 4096;
const MAX_INDENT = 16;
const MAX_QUOTED = 3;

export function readFrontmatter(source: string): Frontmatter {
  const match = BLOCK.exec(source);
  if (match === null) return { meta: {}, yaml: undefined, body: source };
  const yaml = match[1] ?? '';
  const body = source.slice(match[0].length);
  const duplicate = duplicateKey(yaml);
  if (duplicate !== undefined)
    return { meta: undefined, yaml, body, error: `${duplicate} appears twice` };
  const plain = parsed(yaml);
  if (!('error' in plain)) return { ...plain, yaml, body };
  const repair = repaired(yaml);
  const retried = repair === undefined ? plain : parsed(repair);
  if ('error' in retried)
    return { meta: undefined, yaml, body, error: plain.error };
  return { ...retried, yaml, body, error: plain.error, repaired: true };
}

/**
 * The YAML with its broken plain values quoted, `undefined` when Claude
 * Code refuses that repair or may refuse it.
 */
function repaired(yaml: string): string | undefined {
  if (yaml.length > MAX_LENGTH || ANCHOR_OR_ALIAS.test(yaml)) return undefined;
  const lines = yaml.split(/\r?\n/);
  if (lines.some((line) => line.length - line.trimStart().length > MAX_INDENT))
    return undefined;
  let quoted = 0;
  const out: string[] = [];
  for (const line of lines) {
    const [, key, value] = PLAIN_LINE.exec(line) ?? [];
    if (
      key === undefined ||
      value === undefined ||
      !('error' in parsed(line))
    ) {
      out.push(line);
      continue;
    }
    if (/\s#/.test(value) || ++quoted > MAX_QUOTED) return undefined;
    out.push(`${key}: ${JSON.stringify(value.trimEnd())}`);
  }
  return out.join('\n');
}

/**
 * A key that appears twice in one block mapping, by its indentation and the
 * list item it sits in; lines of a block scalar (`|`, `>`) are skipped.
 */
function duplicateKey(yaml: string): string | undefined {
  const scopes: { indent: number; keys: Set<string> }[] = [];
  let scalarIndent: number | undefined;
  for (const line of yaml.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (scalarIndent !== undefined && indent > scalarIndent) continue;
    scalarIndent = undefined;
    const match = KEY_LINE.exec(line);
    if (match === null) continue;
    const [, spaces = '', item, key = '', value = ''] = match;
    const at = item === undefined ? indent : spaces.length + item.length;
    while ((scopes.at(-1)?.indent ?? -1) > at) scopes.pop();
    if (item !== undefined) {
      while ((scopes.at(-1)?.indent ?? -1) >= at) scopes.pop();
    }
    let scope = scopes.at(-1);
    if (scope?.indent !== at) {
      scope = { indent: at, keys: new Set() };
      scopes.push(scope);
    }
    if (scope.keys.has(key)) return key;
    scope.keys.add(key);
    if (/^[|>][-+0-9]*$/.test(value.trim())) scalarIndent = indent;
  }
  return undefined;
}

function parsed(
  yaml: string,
): { readonly meta: Record<string, unknown> } | { readonly error: string } {
  let value: unknown;
  try {
    value = Bun.YAML.parse(yaml);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  if (value === null || value === undefined) return { meta: {} };
  return isRecord(value) ? { meta: value } : { error: 'not a YAML mapping' };
}

export interface Frontmatter {
  /** Its values as Claude Code reads them; `undefined` when not certain. */
  readonly meta: Record<string, unknown> | undefined;
  /** The YAML between the `---` lines; `undefined` when the file has none. */
  readonly yaml: string | undefined;
  /** Everything after the frontmatter, byte for byte. */
  readonly body: string;
  /** Why the YAML as written does not parse or is not certain. */
  readonly error?: string;
  /** True when only the quoting retry parsed it. */
  readonly repaired?: true;
}
