/**
 * The `stubs` rule (docs/plan/inheritance.md, section 5): every generated
 * file of a product (`CODEOWNERS`, the PR and issue templates, the CI stub,
 * `bunfig.toml`)
 * equals what the installed harness renders for it, outside the file's app
 * block. A repo without the harness package pin is not a product and passes
 * with a notice.
 */
import { HARNESS_PACKAGE } from '../harness-facts.ts';
import { generatedFiles, productStubInput, stubDrift } from '../stubs.ts';
import { readPins } from './pins.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'stubs';

export async function checkStubs(root: string): Promise<RuleResult> {
  if ((await readPins(root)).packagePin === undefined)
    return {
      rule: RULE,
      findings: [],
      notices: [
        `no ${HARNESS_PACKAGE} dependency: not a product repo, no stubs`,
      ],
    };
  const input = await productStubInput(root);
  if (typeof input === 'string')
    return { rule: RULE, findings: [{ message: input }], notices: [] };
  const drift = await stubDrift(root, await generatedFiles(input));
  return {
    rule: RULE,
    findings: drift.map((message) => ({ message })),
    notices: [],
  };
}
