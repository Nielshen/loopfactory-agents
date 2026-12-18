import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLessons } from './lessons.ts';

const TODAY = '2026-12-18';
const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** A repo with a rule file and the given lesson files. */
async function repo(lessons: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-lessons-'));
  made.push(root);
  await mkdir(join(root, 'docs/lessons'), { recursive: true });
  await mkdir(join(root, 'src/check'), { recursive: true });
  await writeFile(
    join(root, 'src/check/private.ts'),
    "const RULE = 'private';\n",
  );
  await writeFile(join(root, 'docs/lessons/index.md'), '# Lessons\n');
  for (const [name, text] of Object.entries(lessons))
    await writeFile(join(root, 'docs/lessons', name), text);
  return root;
}

function lesson(fields: string): string {
  return `---\ntype: Lesson\nkind: secret\nscope: generic\n${fields}\n---\n\n# A lesson\n`;
}

async function messages(
  root: string,
  today = TODAY,
  lint: 'error' | 'warn' = 'error',
  env: Record<string, string> = {},
): Promise<string[]> {
  const result = await checkLessons(root, lint, env, today);
  return result.findings.map(
    (finding) => `${finding.file}: ${finding.message}`,
  );
}

describe('lessons rule', () => {
  test('a lesson held by an existing rule, or with a reason and a future recheck, passes', async () => {
    const root = await repo({
      'a.md': lesson('enforced_by: src/check/private.ts'),
      'b.md': lesson(
        'enforced_by:\n  - "src/check/private.ts#\'private\'"\n  - src/check/',
      ),
      'c.md': lesson(
        'not_enforced: true\nreason: only a real cluster shows it\nrecheck: 2027-03-01',
      ),
      'd.md': lesson('enforced_by: owner/repo#12'),
    });
    const result = await checkLessons(root, 'error', {}, TODAY);
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([
      '1 of 4 lessons name a pull request for their rule; `loopfactory lessons --open` lists those not merged yet',
    ]);
  });

  test('a deleted rule file or a rule removed from its file turns its lesson red', async () => {
    const root = await repo({
      'a.md': lesson('enforced_by: src/check/copies.ts'),
      'b.md': lesson('enforced_by: "src/check/private.ts#no-such-rule"'),
    });
    expect(await messages(root)).toEqual([
      'docs/lessons/a.md: enforced_by "src/check/copies.ts": src/check/copies.ts does not exist; the rule that held this lesson is gone, so restore it or name the rule that holds it now',
      'docs/lessons/b.md: enforced_by "src/check/private.ts#no-such-rule": src/check/private.ts no longer contains "no-such-rule"; the rule that held this lesson is gone, so restore it or name the rule that holds it now',
    ]);
  });

  test('a past recheck date fails; today does not', async () => {
    const root = await repo({
      'a.md': lesson(
        'not_enforced: true\nreason: a tool limit\nrecheck: 2026-12-17',
      ),
      'b.md': lesson(
        'not_enforced: true\nreason: a tool limit\nrecheck: 2026-12-18',
      ),
    });
    expect(await messages(root)).toEqual([
      'docs/lessons/a.md: the recheck date 2026-12-17 has passed: look again whether a rule can hold the lesson now, then write `enforced_by`, or a new reason and date',
    ]);
  });

  test('a lesson with neither a rule nor a reason, or with a bad field, fails', async () => {
    const root = await repo({
      'a.md': lesson(''),
      'b.md':
        '---\ntype: Lesson\nkind: vibes\nscope: world\nnot_enforced: yes\nrecheck: 2027-02-30\n---\n',
      'c.md': lesson('enforced_by: ../outside.ts\nnot_enforced: true'),
    });
    expect(await messages(root)).toEqual([
      'docs/lessons/a.md: the lesson names no rule: add `enforced_by` (the paths or pull requests of the rules that hold it), or `not_enforced: true` with a `reason` no rule can hold it and a `recheck` date',
      'docs/lessons/b.md: `kind` is one of boundary, contract, error-path, async, authz, secret, state, test-gap, perf, a11y, duplication, naming, docs, process, tooling, other',
      'docs/lessons/b.md: `scope` is one of generic, template, cluster, app',
      'docs/lessons/b.md: `not_enforced` is `true`; for a rule write `enforced_by` instead',
      'docs/lessons/b.md: `not_enforced` needs a `reason` why no rule can hold it',
      'docs/lessons/b.md: `not_enforced` needs a `recheck` date (YYYY-MM-DD) to look again',
      'docs/lessons/c.md: a lesson has `enforced_by` or `not_enforced`, not both: keep the rule',
    ]);
    const outside = await repo({
      'a.md': lesson('enforced_by: ../outside.ts'),
    });
    expect(await messages(outside)).toEqual([
      'docs/lessons/a.md: enforced_by "../outside.ts": the path must be inside the repo',
    ]);
  });

  test('at warn the findings are warnings; an agent run stays red', async () => {
    const root = await repo({ 'a.md': lesson('enforced_by: gone.ts') });
    const lenient = await checkLessons(root, 'warn', {}, TODAY);
    expect(lenient.findings).toEqual([]);
    expect(lenient.notices[0]).toStartWith(
      'warning: docs/lessons/a.md: enforced_by "gone.ts"',
    );
    expect(
      await messages(root, TODAY, 'warn', { CLAUDECODE: '1' }),
    ).toHaveLength(1);
  });

  test('a repo without docs/lessons passes with a notice', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-lessons-'));
    made.push(root);
    expect(await checkLessons(root, 'error', {}, TODAY)).toEqual({
      rule: 'lessons',
      findings: [],
      notices: ['no docs/lessons/'],
    });
  });
});
