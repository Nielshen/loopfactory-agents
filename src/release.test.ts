import { describe, expect, test } from 'bun:test';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './check/shared.ts';
import { readCase } from './eval/case.ts';
import { inputsHash, runInputs } from './eval/inputs.ts';
import { readHistory } from './eval/records.ts';
import type { EvalRecord, RunResult } from './eval/records.ts';
import { WORKTREE, hashCase, hashTargets } from './eval/targets.ts';
import {
  nextSteps,
  parseReleaseArgs,
  release,
  verifyFindings,
} from './release.ts';
import type { ReleaseDeps } from './release.ts';
import { caseFindings } from './release/suite.ts';
import { sha256 } from './release/tree.ts';

const MANIFEST = `{
  "name": "demo",
  "version": "0.0.0",
  "skills": "./skills/process"
}
`;
const PACKAGE = `{
  "name": "@demo/demo",
  "version": "0.0.0",
  "publishConfig": { "registry": "https://npm.pkg.github.com" },
  "dependencies": { "x": "1.0.0" }
}
`;
const pass: RunResult = { pass: true, failed: [] };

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

async function addCase(root: string, name: string, tags: string) {
  const dir = `evals/cases/${name}`;
  await put(
    root,
    `${dir}/case.yaml`,
    `name: ${name}\ntags: [${tags}]\nmax_turns: 5\nallowed_tools: [Bash]\n`,
  );
  await put(root, `${dir}/prompt.md`, 'Do it.\n');
  await put(root, `${dir}/fixture.sh`, 'true\n');
  await put(root, `${dir}/checks/ok.ts`, 'process.exit(0);\n');
}

/** A committed plugin repo with two cases and an empty history. */
async function pluginRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-release-'));
  await git(root, 'init', '-q', '-b', 'main');
  await put(root, '.claude-plugin/plugin.json', MANIFEST);
  await put(root, 'package.json', PACKAGE);
  await put(root, 'skills/process/alpha/SKILL.md', 'alpha\n');
  await put(root, 'src/a.ts', 'export {};\n');
  await addCase(root, 'one', 'skill:alpha');
  await addCase(root, 'two', 'insurance');
  await put(root, 'evals/history.jsonl', '');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

/** The record `eval green` writes for a case of the working tree. */
async function greenRecord(
  root: string,
  name: string,
  overrides: Partial<EvalRecord> = {},
): Promise<EvalRecord> {
  const { targets } = await readCase(root, name);
  return {
    phase: 'green',
    case: name,
    targets,
    commit: await git(root, 'rev-parse', 'HEAD'),
    text_hash: await hashTargets(root, targets, WORKTREE),
    case_hash: await hashCase(root, name, WORKTREE),
    model: 'claude-opus-5-5',
    runner: 'promptfoo@0.126.0',
    date: '2026-12-11T00:00:00.000Z',
    verdict: 'green',
    runs: [pass, pass, pass],
    ...overrides,
  };
}

async function record(root: string, ...records: EvalRecord[]): Promise<void> {
  await appendFile(
    join(root, 'evals/history.jsonl'),
    records.map((item) => `${JSON.stringify(item)}\n`).join(''),
  );
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      log: (line: string) => out.push(line),
      error: (line: string) => err.push(line),
    },
    out,
    err,
  };
}

/** Steps that pass and a suite that records every case green; counts the calls. */
function deps(root: string, overrides: Partial<ReleaseDeps> = {}) {
  const calls: string[] = [];
  const value: ReleaseDeps = {
    runCheck: async () => {
      calls.push('check');
      return 0;
    },
    runSuite: async () => {
      calls.push('suite');
      await record(
        root,
        await greenRecord(root, 'one'),
        await greenRecord(root, 'two'),
      );
      return 0;
    },
    api: async () => {
      throw new Error('no API in this test');
    },
    ...overrides,
  };
  return { value, calls };
}

describe('parseReleaseArgs', () => {
  test('reads each mode', () => {
    expect(parseReleaseArgs(['prepare', 'v0.1.0'])).toEqual({
      mode: 'prepare',
      version: '0.1.0',
    });
    expect(parseReleaseArgs(['verify', 'v0.1.0'])).toEqual({
      mode: 'verify',
      tag: 'v0.1.0',
    });
    expect(
      parseReleaseArgs(['signature', 'v0.1.0'], {
        GITHUB_REPOSITORY: 'octo/harness',
      }),
    ).toEqual({ mode: 'signature', tag: 'v0.1.0', repo: 'octo/harness' });
    expect(parseReleaseArgs(['checksum', 'HEAD', '--out', 'x'])).toEqual({
      mode: 'checksum',
      ref: 'HEAD',
      out: 'x',
    });
    expect(
      parseReleaseArgs([
        'notes',
        'v0.1.0',
        '--tree-file',
        't',
        '--repo',
        'octo/harness',
      ]),
    ).toEqual({
      mode: 'notes',
      tag: 'v0.1.0',
      repo: 'octo/harness',
      treeFile: 't',
    });
  });

  test('rejects bad versions, tags, repos and flags', () => {
    for (const args of [
      [],
      ['prepare'],
      ['prepare', '0.1'],
      ['prepare', '0.1.0', '--force', 'yes'],
      ['verify', '0.1.0'],
      ['signature', 'v0.1.0'],
      ['signature', 'v0.1.0', '--repo', 'not a repo'],
      ['checksum', 'HEAD'],
      ['checksum', '--out', 'x'],
      ['notes', 'v0.1.0', '--repo', 'octo/harness'],
      ['tag', 'v0.1.0'],
    ])
      expect(parseReleaseArgs(args)).toBeUndefined();
  });
});

describe('release prepare', () => {
  test('bumps the version of plugin.json and package.json alone, runs check and the suite, prints the tag command', async () => {
    const root = await pluginRepo();
    const { value, calls } = deps(root);
    const { io: out, out: lines } = io();
    expect(await release(['prepare', '0.1.0'], out, root, {}, value)).toBe(0);
    expect(calls).toEqual(['check', 'suite']);
    expect(
      await readFile(join(root, '.claude-plugin/plugin.json'), 'utf8'),
    ).toBe(MANIFEST.replace('0.0.0', '0.1.0'));
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(
      PACKAGE.replace('0.0.0', '0.1.0'),
    );
    expect(await git(root, 'diff', '--name-only')).toBe(
      '.claude-plugin/plugin.json\nevals/history.jsonl\npackage.json',
    );
    expect(await git(root, 'ls-files', '--others')).toBe('');
    expect(lines).toContain(
      '       git tag -s v0.1.0 -m "demo v0.1.0" origin/main',
    );
    expect(await git(root, 'tag', '--list')).toBe('');
  });

  test('runs again after a failed attempt left the release files changed', async () => {
    const root = await pluginRepo();
    const failing = deps(root, { runSuite: async () => 1 });
    expect(
      await release(['prepare', '0.1.0'], io().io, root, {}, failing.value),
    ).toBe(1);
    expect(
      await release(['prepare', '0.1.0'], io().io, root, {}, deps(root).value),
    ).toBe(0);
  });

  test('refuses a tree with other changes, before anything runs', async () => {
    const root = await pluginRepo();
    await put(root, 'src/a.ts', 'export const changed = 1;\n');
    const { value, calls } = deps(root);
    const { io: out, err } = io();
    expect(await release(['prepare', '0.1.0'], out, root, {}, value)).toBe(1);
    expect(calls).toEqual([]);
    expect(err.join('\n')).toContain('src/a.ts');
    expect(
      await readFile(join(root, '.claude-plugin/plugin.json'), 'utf8'),
    ).toBe(MANIFEST);
  });

  test('stops at a red check and does not run the suite', async () => {
    const root = await pluginRepo();
    const { value, calls } = deps(root, {
      runCheck: async () => {
        calls.push('check');
        return 1;
      },
    });
    expect(await release(['prepare', '0.1.0'], io().io, root, {}, value)).toBe(
      1,
    );
    expect(calls).toEqual(['check']);
  });

  test('fails when the suite leaves a case without a green record', async () => {
    const root = await pluginRepo();
    const { value } = deps(root, {
      runSuite: async () => {
        await record(
          root,
          await greenRecord(root, 'one'),
          await greenRecord(root, 'two', {
            verdict: 'not-green',
            runs: [pass, pass, { pass: false, failed: ['ok'] }],
          }),
        );
        return 1;
      },
    });
    const { io: out, err } = io();
    expect(await release(['prepare', '0.1.0'], out, root, {}, value)).toBe(1);
    expect(err.join('\n')).toContain(
      'two: the newest record on these inputs is not green (2/3',
    );
  });

  test('runs only the gating cases whose inputs changed, and none when all records hold', async () => {
    const root = await pluginRepo();
    expect(
      await release(['prepare', '0.1.0'], io().io, root, {}, deps(root).value),
    ).toBe(0);
    await git(root, 'commit', '-q', '-am', 'chore(release): records');
    const asked: string[][] = [];
    const again = deps(root, {
      runSuite: async (cases) => {
        asked.push([...cases]);
        await record(root, await greenRecord(root, 'one'));
        return 0;
      },
    });
    const { io: quiet, out } = io();
    expect(
      await release(['prepare', '0.1.0'], quiet, root, {}, again.value),
    ).toBe(0);
    expect(asked).toEqual([]);
    expect(out).toContain(
      'release prepare: every gating case has a valid green record; no eval run needed',
    );
    await put(root, 'skills/process/alpha/SKILL.md', 'alpha, sharper\n');
    await git(root, 'commit', '-q', '-am', 'feat: sharper alpha');
    expect(
      await release(['prepare', '0.1.0'], io().io, root, {}, again.value),
    ).toBe(0);
    expect(asked).toEqual([['one']]);
  });

  test('refuses a version whose tag exists', async () => {
    const root = await pluginRepo();
    await git(root, 'tag', 'v0.1.0');
    const { value, calls } = deps(root);
    expect(await release(['prepare', '0.1.0'], io().io, root, {}, value)).toBe(
      1,
    );
    expect(calls).toEqual([]);
  });
});

/** A repo whose release commit, tagged v0.1.0, carries the suite record of its parent. */
async function releasedRepo(): Promise<string> {
  const root = await pluginRepo();
  expect(
    await release(['prepare', '0.1.0'], io().io, root, {}, deps(root).value),
  ).toBe(0);
  await git(root, 'commit', '-q', '-am', 'chore(release): v0.1.0');
  await git(root, 'tag', 'v0.1.0');
  return root;
}

describe('verifyFindings', () => {
  test('passes on the tagged release commit', async () => {
    const root = await releasedRepo();
    expect(await verifyFindings(root, 'v0.1.0')).toEqual([]);
  });

  test('fails when package.json alone names another version', async () => {
    const root = await releasedRepo();
    await git(root, 'tag', '-d', 'v0.1.0');
    await put(root, 'package.json', PACKAGE.replace('0.0.0', '0.0.9'));
    await git(root, 'commit', '-q', '-am', 'chore: package version drifts');
    await git(root, 'tag', 'v0.1.0');
    expect(await verifyFindings(root, 'v0.1.0')).toEqual([
      'package.json says version 0.0.9, the tag v0.1.0',
    ]);
  });

  /** The released repo with `change` committed and the tag moved onto it. */
  async function changedAfter(
    change: (root: string) => Promise<void>,
  ): Promise<string> {
    const root = await releasedRepo();
    await git(root, 'tag', '-d', 'v0.1.0');
    await change(root);
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'feat: after the suite');
    await git(root, 'tag', 'v0.1.0');
    return root;
  }

  test('a change outside a case’s inputs keeps its record', async () => {
    const root = await changedAfter((dir) =>
      put(dir, 'src/a.ts', 'export const late = 1;\n'),
    );
    expect(await verifyFindings(root, 'v0.1.0')).toEqual([]);
  });

  test('a change to the eval library or runner stales every record', async () => {
    const root = await changedAfter((dir) =>
      put(dir, 'evals/lib/calls.ts', 'export {};\n'),
    );
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(2);
    expect(findings[0]).toContain('one: no green record for this tree');
    expect(findings[0]).toContain('its inputs changed');
    expect(findings[0]).toContain('evals/lib/calls.ts');
  });

  test('a change to one skill’s text stales only the cases of that skill', async () => {
    const root = await changedAfter((dir) =>
      put(dir, 'skills/process/alpha/SKILL.md', 'alpha, sharper\n'),
    );
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('one: no green record on');
  });

  test('a case that runs the CLI goes stale when the CLI changes', async () => {
    const root = await pluginRepo();
    await put(
      root,
      'evals/cases/two/fixture.sh',
      'source "$(dirname "${BASH_SOURCE[0]}")/../../lib/offer-cli.sh"\n',
    );
    await git(root, 'commit', '-q', '-am', 'test: two runs the CLI');
    expect(
      await release(['prepare', '0.1.0'], io().io, root, {}, deps(root).value),
    ).toBe(0);
    await git(root, 'commit', '-q', '-am', 'chore(release): v0.1.0');
    await put(root, 'src/a.ts', 'export const late = 1;\n');
    await git(root, 'commit', '-q', '-am', 'feat: after the suite');
    await git(root, 'tag', 'v0.1.0');
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('two: no green record for this tree');
    expect(findings[0]).toContain('src/a.ts');
  });

  test('fails on a version mismatch, another checkout and a dirty tree', async () => {
    const root = await releasedRepo();
    await git(root, 'tag', 'v0.2.0');
    await put(root, 'untracked.txt', 'x\n');
    const findings = await verifyFindings(root, 'v0.2.0');
    expect(findings).toContain(
      '.claude-plugin/plugin.json says version 0.1.0, the tag v0.2.0',
    );
    expect(findings).toContain(
      'package.json says version 0.1.0, the tag v0.2.0',
    );
    expect(findings.join('\n')).toContain('the working tree has changes');
    expect(findings.join('\n')).toContain('untracked files');
    expect(await verifyFindings(root, 'v0.3.0')).toContain(
      'no tag v0.3.0 in this clone',
    );
  });

  test('ignores records on another model, dirty, short or stale', async () => {
    const root = await pluginRepo();
    await put(
      root,
      '.claude-plugin/plugin.json',
      MANIFEST.replace('0.0.0', '0.1.0'),
    );
    await put(root, 'package.json', PACKAGE.replace('0.0.0', '0.1.0'));
    await record(
      root,
      await greenRecord(root, 'one', { model: 'other-model' }),
      await greenRecord(root, 'one', { dirty: true }),
      await greenRecord(root, 'one', { runs: [pass, pass] }),
      await greenRecord(root, 'one', { case_hash: 'stale' }),
      await greenRecord(root, 'one', { commit: 'f'.repeat(40) }),
      await greenRecord(root, 'two'),
    );
    await git(root, 'commit', '-q', '-am', 'chore(release): v0.1.0');
    await git(root, 'tag', 'v0.1.0');
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain(
      'one: the newest record on these inputs is not green (2/2 at',
    );
  });

  test('the newest record on unchanged inputs decides; a rejected run has no result', async () => {
    const root = await pluginRepo();
    await put(
      root,
      '.claude-plugin/plugin.json',
      MANIFEST.replace('0.0.0', '0.1.0'),
    );
    await put(root, 'package.json', PACKAGE.replace('0.0.0', '0.1.0'));
    const miss = { pass: false, failed: ['ok'] };
    const limit = { pass: false, failed: [], rejected: 'usage limit' };
    await record(
      root,
      await greenRecord(root, 'one'),
      await greenRecord(root, 'one', {
        verdict: 'not-green',
        runs: [pass, pass, miss],
      }),
      await greenRecord(root, 'two', {
        verdict: 'not-green',
        runs: [pass, pass, miss],
      }),
      await greenRecord(root, 'two'),
      await greenRecord(root, 'two', {
        verdict: 'rejected',
        runs: [limit, limit, limit],
      }),
    );
    await git(root, 'commit', '-q', '-am', 'chore(release): v0.1.0');
    await git(root, 'tag', 'v0.1.0');
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain(
      'one: the newest record on these inputs is not green (2/3 at',
    );
  });

  /** A tagged release whose records ran at a squashed branch commit this clone lacks. */
  async function squashedRepo(): Promise<string> {
    const root = await pluginRepo();
    await put(root, 'evals/lib/run.ts', 'export {};\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'feat: the runner');
    const head = await git(root, 'rev-parse', 'HEAD');
    const gone = { commit: 'f'.repeat(40) };
    await record(
      root,
      await greenRecord(root, 'one', {
        ...gone,
        inputs_hash: await inputsHash(root, head, await runInputs(root, 'one')),
      }),
      await greenRecord(root, 'two', {
        ...gone,
        inputs_hash: await inputsHash(root, head, await runInputs(root, 'two')),
      }),
    );
    await put(
      root,
      '.claude-plugin/plugin.json',
      MANIFEST.replace('0.0.0', '0.1.0'),
    );
    await put(root, 'package.json', PACKAGE.replace('0.0.0', '0.1.0'));
    await git(root, 'commit', '-q', '-am', 'chore(release): v0.1.0');
    await git(root, 'tag', 'v0.1.0');
    return root;
  }

  test('a record whose commit was squashed away holds while its inputs hash matches', async () => {
    const root = await squashedRepo();
    expect(await verifyFindings(root, 'v0.1.0')).toEqual([]);
  });

  test('a record whose commit was squashed away goes stale when one input byte changes', async () => {
    const root = await squashedRepo();
    await git(root, 'tag', '-d', 'v0.1.0');
    await put(root, 'evals/lib/run.ts', 'export { };\n');
    await git(root, 'commit', '-q', '-am', 'feat: after the suite');
    await git(root, 'tag', 'v0.1.0');
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(2);
    expect(findings[0]).toContain('one: no green record for this tree');
    expect(findings[0]).toContain("its inputs hash differs from HEAD's");
  });

  test('a record whose commit was squashed away goes stale when an input turns executable', async () => {
    const root = await squashedRepo();
    await git(root, 'tag', '-d', 'v0.1.0');
    await git(root, 'update-index', '--chmod=+x', 'evals/lib/run.ts');
    await git(root, 'commit', '-q', '-m', 'chore: an executable runner');
    await git(root, 'reset', '-q', '--hard');
    await git(root, 'tag', 'v0.1.0');
    const findings = await verifyFindings(root, 'v0.1.0');
    expect(findings).toHaveLength(2);
    expect(findings[0]).toContain("its inputs hash differs from HEAD's");
  });

  test('a record whose commit was squashed away goes stale when the working tree differs from HEAD in an input', async () => {
    const root = await squashedRepo();
    await put(root, 'evals/lib/run.ts', 'export { };\n');
    const findings = await caseFindings(root, await readHistory(root));
    expect(findings.get('one')).toContain('its inputs changed since its run');
    expect(findings.get('one')).toContain('evals/lib/run.ts');
  });

  test('a record without an inputs hash whose commit is not in the clone keeps the old message', async () => {
    const root = await pluginRepo();
    await record(
      root,
      await greenRecord(root, 'one', { commit: 'f'.repeat(40) }),
    );
    const findings = await caseFindings(root, await readHistory(root));
    expect(findings.get('one')).toBe(
      `one: no green record for this tree; its record's commit ${'f'.repeat(40)} is not in this clone`,
    );
  });
});

describe('cases of skills in progress', () => {
  /** The plugin repo plus a case whose one target is a skill in skills/in-progress. */
  async function withInProgressCase(tags: string): Promise<string> {
    const root = await pluginRepo();
    await put(root, 'skills/in-progress/beta/SKILL.md', 'beta\n');
    await addCase(root, 'three', tags);
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'a case of an in-progress skill');
    return root;
  }

  test('are recorded by the suite but never gate a release', async () => {
    const root = await withInProgressCase('skill:beta');
    const { value } = deps(root, {
      runSuite: async () => {
        await record(
          root,
          await greenRecord(root, 'one'),
          await greenRecord(root, 'two'),
          await greenRecord(root, 'three', {
            verdict: 'not-green',
            runs: [pass, pass, { pass: false, failed: ['ok'] }],
          }),
        );
        return 1;
      },
    });
    const { io: out, out: lines, err } = io();
    expect(await release(['prepare', '0.1.0'], out, root, {}, value)).toBe(0);
    expect(err).toEqual([]);
    expect(lines).toContain(
      'release prepare: recorded, not gating (targets in skills/in-progress): three',
    );
    await git(root, 'commit', '-q', '-am', 'chore(release): v0.1.0');
    await git(root, 'tag', 'v0.1.0');
    expect(await verifyFindings(root, 'v0.1.0')).toEqual([]);
  });

  test('gate when one target is shipped, or when the case has no target', async () => {
    for (const tags of ['skill:beta, skill:alpha', 'insurance']) {
      const root = await withInProgressCase(tags);
      const { value } = deps(root);
      const { io: out, err } = io();
      expect(await release(['prepare', '0.1.0'], out, root, {}, value)).toBe(1);
      expect(err.join('\n')).toContain('three: no green record');
    }
  });
});

describe('release signature, checksum and notes', () => {
  test('signature asks GitHub about the tag on the checked-out commit', async () => {
    const root = await releasedRepo();
    const head = await git(root, 'rev-parse', 'HEAD');
    const { value } = deps(root, {
      api: async (path) =>
        path.endsWith('/git/ref/tags/v0.1.0')
          ? { object: { type: 'tag', sha: 'abc' } }
          : {
              tag: 'v0.1.0',
              object: { type: 'commit', sha: head },
              verification: { verified: true, reason: 'valid' },
            },
    });
    const { io: out, out: lines } = io();
    expect(
      await release(
        ['signature', 'v0.1.0', '--repo', 'octo/harness'],
        out,
        root,
        {},
        value,
      ),
    ).toBe(0);
    expect(lines).toEqual(['release signature: ok']);
  });

  test('checksum writes the list and notes print its digest', async () => {
    const root = await releasedRepo();
    const file = join(
      root,
      '..',
      `${root.split('/').at(-1) ?? 'x'}-tree.sha256`,
    );
    const { io: out, out: lines } = io();
    expect(
      await release(
        ['checksum', 'v0.1.0', '--out', file],
        out,
        root,
        {},
        deps(root).value,
      ),
    ).toBe(0);
    const list = await readFile(file, 'utf8');
    expect(list).toContain('  src/a.ts\n');
    expect(lines).toEqual([`${sha256(list)}  ${file}`]);
    const notes = io();
    expect(
      await release(
        ['notes', 'v0.1.0', '--tree-file', file],
        notes.io,
        root,
        { GITHUB_REPOSITORY: 'octo/harness' },
        deps(root).value,
      ),
    ).toBe(0);
    expect(notes.out.join('\n')).toContain(sha256(list));
  });
});

describe('nextSteps', () => {
  test('prints the signed tag command and never a lightweight one', () => {
    const steps = nextSteps('demo', 'v1.2.3').join('\n');
    expect(steps).toContain('git tag -s v1.2.3 -m "demo v1.2.3" origin/main');
    expect(steps).toContain('git push origin v1.2.3');
    expect(steps).not.toMatch(/git tag (?!-s)/);
  });
});
