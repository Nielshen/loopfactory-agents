/**
 * Hotspots for the architecture map from a local codebase-memory index, when
 * the product uses one: the binary is `CODEBASE_MEMORY_MCP`, else
 * `codebase-memory-mcp` on PATH. It is driven through its CLI
 * (`<bin> cli <tool> '<json>'`); the response is the last JSON line of
 * stdout. Without the binary the map has no hotspots and says so.
 */
import { exec, isRecord } from '../check/shared.ts';
import type { Env } from '../quality/git.ts';
import { rankHotspots } from './model.ts';
import type { CallerRow, Hotspot } from './model.ts';

/** The binary, or undefined when the product has none. */
export function memoryBinary(env: Env): string | undefined {
  const configured = env.CODEBASE_MEMORY_MCP;
  if (configured !== undefined && configured !== '') return configured;
  return (
    Bun.which('codebase-memory-mcp', { PATH: env.PATH ?? '' }) ?? undefined
  );
}

/** Indexes the repo and returns a hotspot reader for it. */
export async function memoryIndex(
  binary: string,
  root: string,
  env: Env,
): Promise<(files: readonly string[]) => Promise<Hotspot[]>> {
  const call = async (
    tool: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const result = await exec([binary, 'cli', tool, JSON.stringify(args)], {
      cwd: root,
      env,
    });
    if (result.code !== 0)
      throw new Error(
        `codebase-memory exited ${String(result.code)}: ${(result.stderr || result.stdout).trim()}`,
      );
    return parseResponse(result.stdout);
  };
  const indexed = await call('index_repository', {
    repo_path: root,
    mode: 'full',
  });
  const project = indexed.project;
  if (
    indexed.status !== 'indexed' ||
    typeof project !== 'string' ||
    project.trim() === ''
  )
    throw new Error('codebase-memory did not confirm the index');
  const query = async (cypher: string): Promise<unknown[][]> => {
    const rows = (await call('query_graph', { project, query: cypher })).rows;
    if (!Array.isArray(rows) || !rows.every((row) => Array.isArray(row)))
      throw new Error('codebase-memory returned an invalid graph result');
    return rows as unknown[][];
  };
  return async (files) => {
    if (files.length === 0) return [];
    const list = files.map((file) => JSON.stringify(file)).join(', ');
    const [functions, callers, importerRows] = await Promise.all([
      query(
        `MATCH (f:Function) WHERE f.file_path IN [${list}] RETURN f.name, f.file_path, f.complexity`,
      ),
      query(
        `MATCH (c)-[:CALLS]->(f:Function) WHERE f.file_path IN [${list}] RETURN f.name, f.file_path, c.file_path`,
      ),
      query(
        `MATCH (i:File)-[:IMPORTS]->(m) WHERE m.file_path IN [${list}] RETURN m.file_path, i.file_path`,
      ),
    ]);
    const importers = new Map<string, Set<string>>();
    for (const [module, importer] of importerRows) {
      if (typeof module !== 'string' || typeof importer !== 'string') continue;
      const set = importers.get(module) ?? new Set<string>();
      set.add(importer);
      importers.set(module, set);
    }
    return rankHotspots(
      functions.flatMap(([name, file, complexity]) =>
        typeof name === 'string' && typeof file === 'string'
          ? [{ name, file, complexity: Number(complexity) || 0 }]
          : [],
      ),
      callers.flatMap(([name, file, caller]): CallerRow[] =>
        typeof name === 'string' &&
        typeof file === 'string' &&
        typeof caller === 'string'
          ? [{ name, file, caller }]
          : [],
      ),
      importers,
    );
  };
}

function parseResponse(out: string): Record<string, unknown> {
  const line = out
    .split('\n')
    .map((text) => text.trim())
    .findLast((text) => text.startsWith('{'));
  if (line === undefined)
    throw new Error('codebase-memory returned no JSON response');
  const parsed: unknown = JSON.parse(line);
  if (
    !isRecord(parsed) ||
    'error' in parsed ||
    parsed.isError === true ||
    ('status' in parsed &&
      parsed.status !== 'indexed' &&
      parsed.status !== 'success')
  )
    throw new Error('codebase-memory returned an error');
  return parsed;
}
