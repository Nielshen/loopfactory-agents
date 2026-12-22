import { describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { EvalRecord, RunResult } from '../eval/records.ts';
import { WORKTREE, atCommit, hashCase, hashTargets } from '../eval/targets.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { checkPromptTdd } from './prompt-tdd.ts';
import { exec } from './shared.ts';

const pass: RunResult = { pass: true, failed: [] };
const fail: RunResult = { pass: false, failed: ['no-sleep'] };
const SKILL = 'skills/tests-under-load/SKILL.md';
const TARGET = 'skill:tests-under-load';
const CASE = 'no-foreground-sleep';

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

/** `main` holds one skill and nothing else; HEAD is a feature branch. */
async function repo(): Promise<{ root: string; base: string }> {
  const root = await testTempDir('prompt-tdd-');
  await git(root, 'init', '-q', '-b', 'main');
  await put(root, '.claude-plugin/plugin.json', '{"name":"p"}\n');
  await put(root, SKILL, '---\nname: tests-under-load\n---\n\nNever sleep.\n');
  await put(root, 'README.md', 'readme\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  await git(root, 'switch', '-q', '-c', 'feat/x');
  return { root, base: await git(root, 'rev-parse', 'HEAD') };
}

async function addCase(root: string, name = CASE): Promise<void> {
  const dir = `evals/cases/${name}`;
  await put(
    root,
    `${dir}/case.yaml`,
    `name: ${name}\ntags: [${TARGET}]\nmax_turns: 20\nallowed_tools: [Bash]\n`,
  );
  await put(root, `${dir}/prompt.md`, 'Run ./slow-build.sh.\n');
  await put(root, `${dir}/fixture.sh`, 'git init -q .\n');
  await put(root, `${dir}/checks/no-sleep.ts`, 'process.exit(0);\n');
}

async function record(
  root: string,
  base: string,
  phase: 'red' | 'green' | 'ablation',
  verdict: EvalRecord['verdict'],
  runs: readonly RunResult[],
): Promise<EvalRecord> {
  return {
    phase,
    case: CASE,
    targets: [TARGET],
    commit: base,
    text_hash: await hashTargets(
      root,
      [TARGET],
      phase === 'green' ? WORKTREE : atCommit(base),
    ),
    case_hash: await hashCase(root, CASE),
    model: 'claude-opus-5-5',
    runner: 'promptfoo@0.126.0',
    date: '2026-12-02T00:00:00.000Z',
    verdict,
    runs,
  };
}

async function writeHistory(
  root: string,
  records: readonly EvalRecord[],
): Promise<void> {
  await put(
    root,
    'evals/history.jsonl',
    records.map((item) => `${JSON.stringify(item)}\n`).join(''),
  );
}

async function findings(
  root: string,
  env: Record<string, string> = {},
): Promise<string[]> {
  const result = await checkPromptTdd(root, env);
  return result.findings.map((finding) => finding.message);
}

/** A repo with a changed skill and its new case, ready for records. */
async function changed(): Promise<{ root: string; base: string }> {
  const made = await repo();
  await addCase(made.root);
  await put(made.root, SKILL, 'Run long commands in the background.\n');
  return made;
}

const red = [fail, fail, pass];
const green = [pass, pass, pass];

describe('checkPromptTdd: what is guarded', () => {
  test('passes when no skill or agent text changed', async () => {
    const { root } = await repo();
    await put(root, 'README.md', 'changed\n');
    expect(await findings(root)).toEqual([]);
  });

  test('sees a skill whose name has other letters', async () => {
    const { root } = await repo();
    await put(root, 'skills/prüf/SKILL.md', 'Never sleep.\n');
    const untracked = await findings(root);
    expect(untracked).toHaveLength(1);
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'skill');
    expect(await findings(root)).toEqual(untracked);
  });

  test('exempts a change of whitespace amount or blank lines', async () => {
    const { root } = await repo();
    await put(
      root,
      SKILL,
      '---\nname: tests-under-load\n---\n\nNever   sleep.\n\n\n',
    );
    expect(await findings(root)).toEqual([]);
  });

  test('does not exempt joining two words', async () => {
    const { root } = await repo();
    await put(root, SKILL, '---\nname: tests-under-load\n---\n\nNeversleep.\n');
    expect(await findings(root)).toHaveLength(1);
  });

  test('fails closed on a file in the skills or agents that maps to no target', async () => {
    const { root } = await repo();
    await put(root, 'skills/README.md', 'loaded by nobody, guarded anyway\n');
    await put(root, 'agents/reviewer/prompt.md', 'nested\n');
    const messages = await findings(root);
    expect(messages).toHaveLength(2);
    expect(messages.join('\n')).toContain('belongs to no skill');
  });

  test('a changed hook file changes every agent, no skill', async () => {
    const { root } = await repo();
    await git(root, 'switch', '-q', 'main');
    await put(root, 'agents/reviewer.md', 'review\n');
    await put(root, 'agents/implementer.md', 'implement\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'agents');
    await git(root, 'switch', '-q', 'feat/x');
    await git(root, 'merge', '-q', '--ff-only', 'main');
    await put(root, 'hooks/report-cap.ts', 'cap\n');
    const messages = (await findings(root)).join('\n');
    expect(messages).toContain('agent:implementer changed');
    expect(messages).toContain('agent:reviewer changed');
    expect(messages).not.toContain('skill:');
  });

  test('a tool guard under hooks/guards/ is no agent text', async () => {
    const { root } = await repo();
    await git(root, 'switch', '-q', 'main');
    await put(root, 'agents/reviewer.md', 'review\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'agents');
    await git(root, 'switch', '-q', 'feat/x');
    await git(root, 'merge', '-q', '--ff-only', 'main');
    await put(root, 'hooks/guards/secret-guard.ts', 'guard\n');
    await put(root, 'hooks/guards/hooks.json', '{}\n');
    expect(await findings(root)).toEqual([]);
  });

  test('follows a skill directory the manifest declares', async () => {
    const { root } = await repo();
    await put(
      root,
      '.claude-plugin/plugin.json',
      '{"name":"p","skills":["./skills/process"]}\n',
    );
    await put(root, 'skills/process/tdd-loop/SKILL.md', 'new skill\n');
    expect((await findings(root))[0]).toContain('skill:tdd-loop changed');
  });

  test('takes the base from HEAD^1 on a pull_request event', async () => {
    const { root } = await repo();
    await put(root, SKILL, 'Committed change.\n');
    await git(root, 'commit', '-q', '-am', 'change');
    expect(
      await findings(root, { GITHUB_EVENT_NAME: 'pull_request' }),
    ).toHaveLength(1);
    await put(root, 'README.md', 'later\n');
    await git(root, 'commit', '-q', '-am', 'later');
    expect(await findings(root, { GITHUB_EVENT_NAME: 'pull_request' })).toEqual(
      [],
    );
  });
});

describe('checkPromptTdd: cases and records', () => {
  test('is red for a skill edit without a case', async () => {
    const { root } = await repo();
    await put(root, SKILL, 'Run long commands in the background.\n');
    const messages = await findings(root);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('no case tagged skill:tests-under-load');
  });

  test('is red when the tagged case exists but was not added or changed', async () => {
    const { root } = await repo();
    await addCase(root);
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'case');
    await git(root, 'branch', '-f', 'main');
    await put(root, SKILL, 'Run long commands in the background.\n');
    expect((await findings(root))[0]).toContain('was added or changed');
  });

  test('is red for a case without records', async () => {
    const { root } = await changed();
    expect((await findings(root))[0]).toContain('red record missing');
  });

  test('passes with a red record on the base text and 3 of 3 green on the new text', async () => {
    const { root, base } = await changed();
    await writeHistory(root, [
      await record(root, base, 'red', 'red', red),
      await record(root, base, 'green', 'green', green),
    ]);
    expect(await findings(root)).toEqual([]);
  });

  test('a green record of 2 of 3 blocks, even with a later 3 of 3 (no retry until green)', async () => {
    const { root, base } = await changed();
    await writeHistory(root, [
      await record(root, base, 'red', 'red', red),
      await record(root, base, 'green', 'not-green', [pass, pass, fail]),
      await record(root, base, 'green', 'green', green),
    ]);
    expect((await findings(root))[0]).toContain('passed 2 of 3');
  });

  test('a counter-check blocks, even with a later red (no retry until red)', async () => {
    const { root, base } = await changed();
    await writeHistory(root, [
      await record(root, base, 'red', 'counter-check', green),
      await record(root, base, 'red', 'red', red),
      await record(root, base, 'green', 'green', green),
    ]);
    expect((await findings(root))[0]).toContain('is counter-check');
  });

  test('recomputes the verdict from the runs', async () => {
    const { root, base } = await changed();
    await writeHistory(root, [
      await record(root, base, 'red', 'red', red),
      await record(root, base, 'green', 'green', [pass, fail, pass]),
    ]);
    expect((await findings(root))[0]).toContain('passed 2 of 3');
    await writeHistory(root, [
      await record(root, base, 'red', 'red', [
        fail,
        fail,
        { ...fail, rejected: 'timeout' },
      ]),
      await record(root, base, 'green', 'green', green),
    ]);
    expect((await findings(root))[0]).toContain('runs are rejected, not red');
  });

  test('needs exactly 3 runs, the pinned model and one runner', async () => {
    const { root, base } = await changed();
    const redRecord = await record(root, base, 'red', 'red', red);
    const greenRecord = await record(root, base, 'green', 'green', green);
    await writeHistory(root, [
      redRecord,
      { ...greenRecord, runs: [pass, pass] },
    ]);
    expect((await findings(root))[0]).toContain('has 2 runs, needs 3');
    await writeHistory(root, [{ ...redRecord, model: 'cheap' }, greenRecord]);
    expect((await findings(root))[0]).toContain('ran on cheap');
    await writeHistory(root, [
      redRecord,
      { ...greenRecord, runner: 'other@1' },
    ]);
    expect((await findings(root))[0]).toContain('different runners');
  });

  test('is red when the text changed after the green run (stale hash)', async () => {
    const { root, base } = await changed();
    await writeHistory(root, [
      await record(root, base, 'red', 'red', red),
      await record(root, base, 'green', 'green', green),
    ]);
    await put(root, SKILL, 'Edited after the run.\n');
    expect((await findings(root))[0]).toContain(
      'green record is stale: the text it ran against is not the current text',
    );
  });

  test('is red when the case changed after the runs (stale hash)', async () => {
    const { root, base } = await changed();
    await writeHistory(root, [
      await record(root, base, 'red', 'red', red),
      await record(root, base, 'green', 'green', green),
    ]);
    await put(root, `evals/cases/${CASE}/prompt.md`, 'Run it now.\n');
    expect((await findings(root))[0]).toContain(
      'red record is stale: the case changed after it ran',
    );
  });

  test('is red when the red record ran against other text than the base', async () => {
    const { root, base } = await changed();
    const redRecord = await record(root, base, 'red', 'red', red);
    await writeHistory(root, [
      { ...redRecord, text_hash: 'f'.repeat(64) },
      await record(root, base, 'green', 'green', green),
    ]);
    expect((await findings(root))[0]).toContain(
      'red record is stale: the text it ran against is not the base text',
    );
  });

  test('reports a malformed history file as a finding', async () => {
    const { root } = await changed();
    await put(root, 'evals/history.jsonl', '{not json\n');
    expect((await findings(root))[0]).toContain('history.jsonl:1: not JSON');
  });

  test('skips with a notice when there is no base', async () => {
    const root = await testTempDir('prompt-tdd-');
    await git(root, 'init', '-q', '-b', 'trunk');
    const result = await checkPromptTdd(root, {});
    expect(result.findings).toEqual([]);
    expect(result.notices).toHaveLength(1);
  });
});

describe('checkPromptTdd: deletion', () => {
  test('needs an ablation record run before the deletion, delta 0, 3 runs per arm', async () => {
    const { root, base } = await repo();
    await addCase(root);
    const ablation: EvalRecord = {
      ...(await record(root, base, 'ablation', 'ablation', green)),
      without: green,
      delta: 0,
    };
    await rm(join(root, 'skills'), { recursive: true });
    expect((await findings(root))[0]).toContain(
      'deleted without a valid ablation record',
    );
    await writeHistory(root, [ablation]);
    expect(await findings(root)).toEqual([]);
    await writeHistory(root, [{ ...ablation, without: [pass, fail, fail] }]);
    expect(await findings(root)).toHaveLength(1);
    await writeHistory(root, [{ ...ablation, runs: [], without: [] }]);
    expect(await findings(root)).toHaveLength(1);
    await writeHistory(root, [{ ...ablation, case_hash: 'f'.repeat(64) }]);
    expect(await findings(root)).toHaveLength(1);
  });
});

describe('checkPromptTdd: rename', () => {
  /** `main` holds the skill and its case; the branch renames both. */
  async function renamed(
    tagAtBase: boolean,
  ): Promise<{ root: string; base: string }> {
    const { root } = await repo();
    await git(root, 'switch', '-q', 'main');
    await addCase(root);
    if (!tagAtBase)
      await put(
        root,
        `evals/cases/${CASE}/case.yaml`,
        `name: ${CASE}\ntags: [lesson:x]\nmax_turns: 20\nallowed_tools: [Bash]\n`,
      );
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'case');
    await git(root, 'switch', '-q', '-C', 'feat/x');
    const base = await git(root, 'rev-parse', 'HEAD');
    await git(root, 'mv', `evals/cases/${CASE}`, 'evals/cases/renamed-case');
    await put(
      root,
      'evals/cases/renamed-case/case.yaml',
      `name: renamed-case\ntags: [${TARGET}, skill:renamed]\nmax_turns: 20\nallowed_tools: [Bash]\n`,
    );
    await rm(join(root, 'skills/tests-under-load'), { recursive: true });
    await put(root, 'skills/renamed/SKILL.md', 'Run it in the background.\n');
    const both = [TARGET, 'skill:renamed'];
    const of = async (
      phase: 'red' | 'green',
      runs: readonly RunResult[],
    ): Promise<EvalRecord> => ({
      ...(await record(root, base, phase, phase, runs)),
      case: 'renamed-case',
      targets: both,
      case_hash: await hashCase(root, 'renamed-case'),
      text_hash: await hashTargets(
        root,
        both,
        phase === 'green' ? WORKTREE : atCommit(base),
      ),
    });
    await writeHistory(root, [await of('red', red), await of('green', green)]);
    return { root, base };
  }

  test('a skill folded into another is covered by its renamed case tagged with both', async () => {
    const { root } = await renamed(true);
    expect(await findings(root)).toEqual([]);
    await put(
      root,
      'evals/cases/other/case.yaml',
      `name: other\ntags: [${TARGET}, insurance]\nmax_turns: 20\nallowed_tools: [Bash]\n`,
    );
    await put(root, 'evals/cases/other/prompt.md', 'x\n');
    await put(root, 'evals/cases/other/fixture.sh', 'true\n');
    await put(root, 'evals/cases/other/checks/ok.ts', 'process.exit(0);\n');
    expect((await findings(root)).join('\n')).toContain(`${TARGET} deleted`);
  });

  test('a tag added in the same diff does not cover a deletion', async () => {
    const { root } = await renamed(false);
    expect((await findings(root)).join('\n')).toContain(`${TARGET} deleted`);
  });
});

describe('checkPromptTdd: narrowing', () => {
  /** A skill of two lines with its case and a 3 of 3 green on the base text. */
  async function narrowed(
    after: string,
  ): Promise<{ root: string; base: string; body: string }> {
    const made = await repo();
    await git(made.root, 'switch', '-q', 'main');
    await put(
      made.root,
      SKILL,
      '---\nname: tests-under-load\n---\n\nNever sleep.\nRun it in the background.\n',
    );
    await addCase(made.root);
    await git(made.root, 'add', '.');
    await git(made.root, 'commit', '-q', '-m', 'two lines');
    await git(made.root, 'switch', '-q', '-c', 'feat/narrow');
    const base = await git(made.root, 'rev-parse', 'HEAD');
    const before = await record(made.root, base, 'green', 'green', green);
    await put(made.root, SKILL, after);
    const body = join(made.root, 'body.md');
    await writeFile(body, `## Summary\n\nNarrowing: ${TARGET}\n`);
    await writeHistory(made.root, [
      {
        ...before,
        text_hash: await hashTargets(made.root, [TARGET], atCommit(base)),
      },
      await record(made.root, base, 'green', 'green', green),
    ]);
    return { root: made.root, base, body };
  }

  const QUOTED =
    '---\nname: "tests-under-load"\n---\n\nNever sleep.\nRun it in the background.\n';

  test('a named same-behaviour change passes with 3 of 3 green on the new text, no red, no changed case', async () => {
    const { root, body } = await narrowed(QUOTED);
    expect(await findings(root, { LOOPFACTORY_PR_BODY_FILE: body })).toEqual(
      [],
    );
  });

  test('changed shared eval code sends it the normal way', async () => {
    for (const shared of ['evals/lib/calls.ts', 'evals/cases/sections.ts']) {
      const { root, body } = await narrowed(QUOTED);
      await put(root, shared, 'export const easy = true;\n');
      expect(
        (await findings(root, { LOOPFACTORY_PR_BODY_FILE: body }))[0],
      ).toContain('shared eval code');
    }
  });

  test('a case changed in the same PR sends it the normal way', async () => {
    const { root, body, base } = await narrowed(QUOTED);
    await put(
      root,
      `evals/cases/${CASE}/prompt.md`,
      'Run ./slow-build.sh now.\n',
    );
    await writeHistory(root, [
      await record(root, base, 'green', 'green', green),
    ]);
    expect(
      (await findings(root, { LOOPFACTORY_PR_BODY_FILE: body }))[0],
    ).toContain('changed in this PR');
  });

  test('the same change not named in the PR body still needs red and green', async () => {
    const { root } = await narrowed(QUOTED);
    const empty = join(root, 'empty.md');
    await writeFile(empty, '## Summary\n\nNo narrowing.\n');
    expect(
      (await findings(root, { LOOPFACTORY_PR_BODY_FILE: empty }))[0],
    ).toContain('no case tagged');
  });

  test('a named text addition does not pass as a narrowing', async () => {
    const { root, body } = await narrowed(
      '---\nname: tests-under-load\n---\n\nNever sleep.\nRun it in the background.\nAlso poll every second.\n',
    );
    expect(
      (await findings(root, { LOOPFACTORY_PR_BODY_FILE: body }))[0],
    ).toContain('not same-behaviour');
  });
});
