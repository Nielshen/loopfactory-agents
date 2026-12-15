/**
 * The YAML frontmatter of a skill, agent or command file, read the way
 * Claude Code reads it: when the YAML does not parse, it retries with each
 * top-level `key: value` line quoted whose value does not parse on its own
 * (an unquoted `: ` in a description is the usual cause), and uses what
 * that retry gives.
 */
import { isRecord } from './check/shared.ts';

const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const PLAIN_LINE = /^([A-Za-z_-]+):[ \t]+(\S.*)$/;

export function readFrontmatter(source: string): Frontmatter {
  const match = BLOCK.exec(source);
  if (match === null) return { meta: {}, yaml: undefined, body: source };
  const yaml = match[1] ?? '';
  const body = source.slice(match[0].length);
  const plain = parsed(yaml);
  if (!('error' in plain)) return { ...plain, yaml, body };
  const retried = parsed(quotePlainValues(yaml));
  if ('error' in retried)
    return { meta: undefined, yaml, body, error: plain.error };
  return { ...retried, yaml, body, error: plain.error, repaired: true };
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

function quotePlainValues(yaml: string): string {
  return yaml
    .split(/\r?\n/)
    .map((line) => {
      const [, key, value] = PLAIN_LINE.exec(line) ?? [];
      if (
        key === undefined ||
        value === undefined ||
        !('error' in parsed(line))
      )
        return line;
      return `${key}: ${JSON.stringify(value.trimEnd())}`;
    })
    .join('\n');
}

export interface Frontmatter {
  /** Its values as Claude Code reads them; `undefined` when even the retry fails. */
  readonly meta: Record<string, unknown> | undefined;
  /** The YAML between the `---` lines; `undefined` when the file has none. */
  readonly yaml: string | undefined;
  /** Everything after the frontmatter, byte for byte. */
  readonly body: string;
  /** Why the YAML as written does not parse. */
  readonly error?: string;
  /** True when only the quoting retry parsed it. */
  readonly repaired?: true;
}
