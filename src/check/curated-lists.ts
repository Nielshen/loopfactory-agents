/**
 * The curated lists of the `curated-deps` rule (`curated-deps.ts`):
 * `crates.toml` and `npm.toml` in the kit's `curated/` directory, parsed and
 * validated, and the path helpers the Cargo and npm halves share.
 */
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { isRecord } from './shared.ts';

const SCHEMA = 1;

export function parseCrateList(value: unknown): CrateList {
  const table = schemaTable(value);
  const crates = new Map<string, CrateRow>();
  for (const [index, row] of entries(table.crate, 'crate')) {
    const name = nameOf(row, `crate[${index}]`);
    const defaults = row['default-features'] ?? true;
    if (typeof defaults !== 'boolean')
      throw new Error(`${name}.default-features must be true or false`);
    if (row.version !== undefined && typeof row.version !== 'string')
      throw new Error(`${name}.version must be a string`);
    crates.set(name, {
      name,
      features: optionalList(row.features, `${name}.features`),
      defaultFeatures: defaults,
      version: row.version,
      use: useOf(row.use, name, 'runtime'),
    });
  }
  const refused = entries(table.refused, 'refused').map(([index, row]) => {
    const name = nameOf(row, `refused[${index}]`);
    return {
      name,
      features: optionalList(row.features, `${name}.features`),
      instead: typeof row.instead === 'string' ? row.instead : 'another way',
    };
  });
  return { crates, refused };
}

export function parseNpmList(value: unknown): NpmList {
  const table = schemaTable(value);
  const packages = new Map<string, Use>();
  for (const [index, row] of entries(table.package, 'package')) {
    const name = nameOf(row, `package[${index}]`);
    packages.set(name, useOf(row.use, name, undefined));
  }
  return { packages };
}

function schemaTable(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || value.schema !== SCHEMA)
    throw new Error(`schema must be ${SCHEMA}`);
  return value;
}

function entries(
  value: unknown,
  key: string,
): [number, Record<string, unknown>][] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((row) => isRecord(row)))
    throw new Error(`[[${key}]] must be a list of tables`);
  return value.map((row: Record<string, unknown>, index) => [index, row]);
}

function nameOf(row: Record<string, unknown>, where: string): string {
  if (typeof row.name !== 'string' || row.name === '')
    throw new Error(`${where} has no name`);
  return row.name;
}

function optionalList(
  value: unknown,
  where: string,
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new Error(`${where} must be a list of names`);
  return value.map(String);
}

function useOf(value: unknown, name: string, fallback: Use | undefined): Use {
  if (value === 'runtime' || value === 'dev') return value;
  if (value === undefined && fallback !== undefined) return fallback;
  throw new Error(`${name}.use must be "runtime" or "dev"`);
}

/**
 * Whether a path lies in the repo (any of its roots), after symbolic links:
 * a link in the repo that points outside is outside.
 */
export function inside(roots: readonly string[], path: string): boolean {
  const base = roots[0] ?? '.';
  const absolute = resolve(base, path);
  let real = absolute;
  try {
    real = realpathSync(absolute);
  } catch {
    // Not there (yet): the path as written.
  }
  return [absolute, real].every((candidate) =>
    roots.some((root) => {
      const rel = relative(root, candidate);
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    }),
  );
}

export function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

export interface CrateList {
  readonly crates: ReadonlyMap<string, CrateRow>;
  readonly refused: readonly Refusal[];
}

export interface CrateRow {
  readonly name: string;
  /** The only features a dependency may name; undefined: see `defaultFeatures`. */
  readonly features: readonly string[] | undefined;
  /**
   * False where the default features are refused: then only `features`
   * are allowed, none without them.
   */
  readonly defaultFeatures: boolean;
  /** The requirement a decision fixed. */
  readonly version: string | undefined;
  readonly use: Use;
}

export interface Refusal {
  readonly name: string;
  /** Only these features are refused; undefined: the whole crate. */
  readonly features: readonly string[] | undefined;
  readonly instead: string;
}

export interface NpmList {
  readonly packages: ReadonlyMap<string, Use>;
}

export type Use = 'runtime' | 'dev';
