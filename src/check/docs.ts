/**
 * Docs rule (docs/plan/layout.md, section 3): the docs linter of `@nielshen/loopfactory/remark` over
 * every `.md` file under `docs/` (hidden ones too, `node_modules` not), with
 * every warning fatal.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { base } from '../../config/remark.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'docs';
const BUNDLE = 'docs';

export async function checkDocs(root: string): Promise<RuleResult> {
  if (!(await isDirectory(join(root, BUNDLE))))
    return { rule: RULE, findings: [], notices: ['no docs/: skipped'] };
  const processor = base(BUNDLE).freeze();
  const findings: Finding[] = [];
  for (const path of await markdownFiles(root, BUNDLE))
    findings.push(...(await lint(processor, root, path)));
  return { rule: RULE, findings, notices: [] };
}

async function lint(
  processor: ReturnType<typeof base>,
  root: string,
  path: string,
): Promise<Finding[]> {
  let value: string;
  try {
    value = await readFile(join(root, path), 'utf8');
  } catch (error) {
    return [{ file: path, message: `cannot be read: ${String(error)}` }];
  }
  const { promise, resolve, reject } = Promise.withResolvers<Finding[]>();
  processor.run(
    processor.parse(value),
    { cwd: root, path, value },
    (error, _tree, file) => {
      if (error !== undefined || file === undefined) {
        reject(error ?? new Error(`${path}: not linted`));
        return;
      }
      resolve(
        file.messages.map(({ line, source, ruleId, reason }) => ({
          file: path,
          ...(line === undefined ? {} : { line }),
          message: `${source ?? 'remark'}:${ruleId ?? 'error'} ${reason}`,
        })),
      );
    },
  );
  return promise;
}

/** The `.md` files under `dir`, relative to `root`, through symbolic links too. */
async function markdownFiles(root: string, dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of (await readdir(join(root, dir))).toSorted()) {
    if (name === 'node_modules') continue;
    const path = join(dir, name);
    if (await isDirectory(join(root, path)))
      found.push(...(await markdownFiles(root, path)));
    else if (extname(name) === '.md') found.push(path);
  }
  return found;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
