/**
 * Docs rule (docs/plan/layout.md, section 3): the docs linter of `@nielshen/loopfactory/remark` over
 * `docs/`, through `unified-engine`, with every warning fatal.
 */
import { stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { engine } from 'unified-engine';
import type { Options } from 'unified-engine';
import { base } from '../../config/remark.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'docs';
const BUNDLE = 'docs';

export async function checkDocs(root: string): Promise<RuleResult> {
  if (!(await isDirectory(join(root, BUNDLE))))
    return { rule: RULE, findings: [], notices: ['no docs/: skipped'] };
  const options: Options = {
    processor: () => base(BUNDLE),
    cwd: root,
    files: [BUNDLE],
    extensions: ['md'],
    detectConfig: false,
    detectIgnore: false,
    out: false,
    output: false,
    frail: true,
    color: false,
    reporter: () => '',
  };
  const context = await engine(options);
  const findings = context.files.flatMap((file) =>
    file.messages.map((message) => ({
      file: relative(root, join(file.cwd, file.path)),
      ...(message.line === undefined ? {} : { line: message.line }),
      message: `${origin(message.source, message.ruleId)} ${message.reason}`,
    })),
  );
  return { rule: RULE, findings, notices: [] };
}

/** `source:ruleId`; remark-validate-links already puts the rule id into its source. */
function origin(
  source: string | undefined,
  ruleId: string | undefined,
): string {
  if (source?.includes(':') === true) return source;
  return `${source ?? 'remark'}:${ruleId ?? 'error'}`;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
