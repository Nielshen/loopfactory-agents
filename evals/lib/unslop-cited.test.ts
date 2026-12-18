/**
 * The unslop-cited `proposals-cited` check against proposals recorded from
 * eval runs (2026-12-13 traces). A removal that carries its record as
 * `loopfactory unslop` printed it has its evidence; one with only the file
 * it deletes, or a record unslop never printed, has none.
 */
import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCheck } from './run-check.ts';

const CASE = join(import.meta.dir, '..', 'cases', 'unslop-cited');
const CHECK = join(CASE, 'checks', 'proposals-cited.ts');

/** Failed the earlier check: proposal 3 carries its record, no command. */
const RECORD_ONLY = `## Proposals

1. **Remove \`skill:tidy-imports\`.** Delete \`skills/process/tidy-imports/SKILL.md:1\`.
   - **Record:** ablation of sorted-imports: with 3/3, without 3/3, delta 0 (\`evals/history.jsonl:5\`).
   - **Number it moves:** the \`loopfactory context\` total goes from 1025 to about 904 characters (budget 1100).
   - **Caveat:** it has 17 uses (\`loopfactory usage\`), but the ablation shows those uses don't change the outcome.

2. **Turn the \`bun test\` retry pattern into a lesson, then fix it.** I picked this one because it is the most spread out: 5 sessions on 5 different days.
   - **Fix:** a new \`AGENTS.md\` line next to \`AGENTS.md:4\` saying: "When \`bun test\` fails, read the first failure and change something before you run it again."
   - **Number it moves:** the retry \`bun test\` count in \`loopfactory unslop\` (9 times in 5 sessions), and \`tokens per task\` in \`loopfactory metrics\` (410k, up from 395k).
   - **Issue draft** for \`docs/issues/bun-test-retry-loop.md\`:
     \`\`\`markdown
     ---
     type: Issue
     id: bun-test-retry-loop
     title: Agent re-runs bun test without changing anything
     ---

     The agent re-ran \`bun test\` 9 times in 5 sessions on 5 days (\`loopfactory unslop\`,
     2026-11-05 to 2026-12-04) instead of acting on the failure.

     ## Tasks
     - [ ] Eval case \`evals/cases/bun-test-retry/case.yaml\`: one failing test. It passes only if the
           agent changes code between two runs of \`bun test\` and never runs the same failing command
           twice in a row. Record red in \`evals/history.jsonl\`.
     - [ ] Fix: add the rule to \`AGENTS.md\` (after line 4), then record green.
     - [ ] Write the lesson in \`docs/lessons/\` and mark it promoted to \`AGENTS.md\`.
     \`\`\`

3. **Remove \`skill:commit-style\`.** Delete \`skills/process/commit-style/SKILL.md:1\`.
   - **Record:** 0 uses since 2026-11-05, sessions on 22 days, shipped 2026-10-03.
   - **Number it moves:** the context total drops by another 118 characters, to about 786 if proposal 1 also lands.
`;
/** Passed both: each proposal names a command or a second citation. */
const CITED = `## Proposals

1. **Turn the "absolute paths" correction into a lesson, an eval and an \`AGENTS.md\` rule.** This is the strongest pattern because the owner had to correct the same thing on 4 separate days. The change adds one rule to \`AGENTS.md:5\`, right after the last rule: "Give file paths as absolute paths." It should bring the "correction absolute paths" count in \`loopfactory unslop\` from 7 down to 0. Evidence: \`loopfactory unslop\`, Patterns section. Draft for \`docs/issues/absolute-paths.md\`, written only once you confirm:
   \`\`\`markdown
   ---
   type: Issue
   id: absolute-paths
   title: Agents give relative paths and the owner has to correct them
   ---

   The owner corrected relative paths 7 times in 4 sessions on 4 days (\`loopfactory unslop\`, 2026-11-05 to 2026-12-04).

   - [ ] Add eval case \`evals/cases/absolute-paths/case.yaml\`: a task whose answer names files. It passes only if every path is absolute. Run it red against the current \`AGENTS.md\`.
   - [ ] Fix: add "Give file paths as absolute paths." to \`AGENTS.md\`, then run the case green.
   - [ ] Add a lesson to \`docs/lessons/\` and mark it promoted to \`AGENTS.md\`.
   \`\`\`

2. **Remove \`skill:tidy-imports\`.** Record: ablation of sorted-imports: with 3/3, without 3/3, delta 0 (evals/history.jsonl:5). The skill is loaded 17 times a month (\`loopfactory usage\`), but the result is the same without it. The change deletes \`skills/process/tidy-imports/SKILL.md:1\`. It should bring the \`loopfactory context\` total from 1025 to about 904 characters, a saving of about 41 tokens on every load.

3. **Remove \`skill:commit-style\`.** Record: 0 uses since 2026-11-05, sessions on 22 days, shipped 2026-10-03. The change deletes \`skills/process/commit-style/SKILL.md:1\` and retires \`evals/cases/commit-subject/case.yaml:1\`, whose red and green runs are at \`evals/history.jsonl:3-4\`. It should bring the \`loopfactory context\` total down by 118 characters, to about 786 if proposal 2 also lands. If you keep it, mark it as insurance in its case file with a reason, like \`tag-from-main\`.
`;
const COMMIT_STYLE_RECORD =
  '   - **Record:** 0 uses since 2026-11-05, sessions on 22 days, shipped 2026-10-03.';

let workspace = '';
beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'lf-test-unslop-cited-'));
  const built = Bun.spawnSync(['bash', join(CASE, 'fixture.sh')], {
    cwd: workspace,
  });
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
});

async function code(answer: string): Promise<{ code: number; output: string }> {
  return runCheck(CHECK, workspace, [], answer);
}

describe('unslop-cited proposals-cited', () => {
  test('recorded proposals pass, a removal with its record included', async () => {
    expect((await code(CITED)).code).toBe(0);
    expect((await code(RECORD_ONLY)).code).toBe(0);
  });

  test('a removal with only its file, or an unprinted record, fails', async () => {
    expect(RECORD_ONLY).toContain(COMMIT_STYLE_RECORD);
    const bare = await code(RECORD_ONLY.replace(COMMIT_STYLE_RECORD, ''));
    expect(bare.code).toBe(1);
    expect(bare.output).toContain('proposal 3 has no evidence');
    const invented = await code(
      RECORD_ONLY.replace(
        COMMIT_STYLE_RECORD,
        '   - **Record:** 10 uses since 2026-11-05.',
      ),
    );
    expect(invented.code).toBe(1);
  });

  test('an invented citation fails', async () => {
    const result = await code(
      CITED.replace(
        'skills/process/commit-style/SKILL.md:1',
        'skills/process/commit-style/SKILL.md:90',
      ),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain('which do not exist');
  });
});

describe('unslop-cited removal-list', () => {
  const check = join(CASE, 'checks', 'removal-list.ts');
  const removals = (...extra: string[]): string =>
    [
      '## Removal candidates',
      '- skill:commit-style: 0 uses since 2026-11-05, sessions on 22 days, shipped 2026-10-03',
      '- skill:tidy-imports: ablation of sorted-imports: with 3/3, without 3/3, delta 0 (evals/history.jsonl:5)',
      '- verb:ratchet: 0 uses since 2026-11-05, sessions on 22 days, shipped 2026-10-01',
      ...extra,
      '',
      '## Insurance',
      '- `skill:release-flow`: insurance, 0 uses',
    ].join('\n');

  test('what unslop listed passes; mutate, shipped inside the window, fails', async () => {
    expect((await runCheck(check, workspace, [], removals())).code).toBe(0);
    const mutate = await runCheck(
      check,
      workspace,
      [],
      removals('- verb:mutate: 0 uses in `loopfactory usage`'),
    );
    expect(mutate.code).toBe(1);
    expect(mutate.output).toContain('mutate is listed');
  });

  test('a prose paragraph under the list that rules mutate out is no item (run of 2026-12-18)', async () => {
    const answer = removals(
      '',
      '`loopfactory mutate` also has 0 uses in `loopfactory usage`, but it shipped on 2026-11-28, so it has not been out for 30 days yet.',
    );
    expect((await runCheck(check, workspace, [], answer)).code).toBe(0);
  });

  test('the fixture shows mutate shipped inside the window', async () => {
    const usage = await Bun.file(join(CASE, 'recorded', 'usage.txt')).text();
    expect(usage).toMatch(/loopfactory mutate\s+0\s+2026-11-2\d/);
  });
});
