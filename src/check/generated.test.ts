import { afterAll, describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureRepo, removeFixtures } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import { checkGenerated, headerProblem } from './generated.ts';
import type { GeneratedTree, Regenerate } from './generated.ts';

afterAll(removeFixtures);

/** Matches a string that holds `text`. */
function containing(text: string): string {
  return expect.stringContaining(text) as string;
}

const HEADER =
  '// @generated from crates/api/src by crates/api/tests/generate.rs.\n// Do not edit.\n';
const ALERT = `${HEADER}export type Alert = { id: string };\n`;
const RUST = 'pub struct Alert { pub id: String }\n';

/** A command that fails if it runs: proves the rule did not run it. */
const NEVER_RUN = [process.execPath, '-e', 'process.exit(9)'];

function tree(
  regenerate: Regenerate = 'never',
  command: readonly string[] = NEVER_RUN,
): GeneratedTree {
  return {
    path: 'web/src/api/gen',
    from: ['crates/api/**'],
    command,
    regenerate,
  };
}

/** `main` with the Rust type and its generated file, then a feature branch. */
async function repo(): Promise<FixtureRepo> {
  const made = await fixtureRepo('generated-', {
    'crates/api/src/lib.rs': RUST,
    'web/src/api/gen/Alert.ts': ALERT,
    'web/src/api/gen/index.ts': `${HEADER}export type { Alert } from './Alert';\n`,
  });
  await made.git('switch', '--quiet', '-c', 'feat/x');
  return made;
}

async function run(
  made: FixtureRepo,
  trees: readonly GeneratedTree[] = [tree()],
): Promise<{ messages: string[]; notices: readonly string[] }> {
  const result = await checkGenerated(made.root, trees, made.env);
  return {
    messages: result.findings.map(
      (finding) => `${finding.file ?? ''}: ${finding.message}`,
    ),
    notices: result.notices,
  };
}

describe('generated', () => {
  test('an untouched tree with headers passes without running the generator', async () => {
    expect((await run(await repo())).messages).toEqual([]);
  });

  test('a hand edit under gen fails from the diff alone', async () => {
    const made = await repo();
    await made.commit('edit', {
      'web/src/api/gen/Alert.ts': `${HEADER}export type Alert = { id: number };\n`,
    });
    const { messages } = await run(made);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('web/src/api/gen/Alert.ts');
    expect(messages[0]).toContain(
      'changed with no change to crates/api/**: a generated file is never edited by hand',
    );
  });

  test('an uncommitted edit and a deleted generated file count as hand edits', async () => {
    const made = await repo();
    await made.write({ 'web/src/api/gen/Alert.ts': `${ALERT}// more\n` });
    await rm(join(made.root, 'web/src/api/gen/index.ts'));
    const { messages } = await run(made);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(
      'web/src/api/gen/Alert.ts, web/src/api/gen/index.ts changed',
    );
  });

  test('a from glob that covers the tree itself does not excuse a hand edit', async () => {
    const made = await repo();
    await made.commit('edit', { 'web/src/api/gen/Alert.ts': `${ALERT}// x\n` });
    const { messages } = await run(made, [
      { ...tree(), from: ['web/**', 'crates/api/**'] },
    ]);
    expect(messages).toEqual([containing('changed with no change to web/**')]);
  });

  test('a change under gen with its source changed passes', async () => {
    const made = await repo();
    await made.commit('regenerate', {
      'crates/api/src/lib.rs': 'pub struct Alert { pub id: u32 }\n',
      'web/src/api/gen/Alert.ts': `${HEADER}export type Alert = { id: number };\n`,
    });
    expect((await run(made)).messages).toEqual([]);
  });

  test('a missing header fails, and so does one that names no source', async () => {
    const made = await repo();
    await made.commit('two files', {
      'crates/api/src/lib.rs': `${RUST}pub struct Role;\n`,
      'web/src/api/gen/Role.ts': 'export type Role = "admin";\n',
      'web/src/api/gen/User.ts': '// @generated\nexport type User = {};\n',
    });
    const { messages } = await run(made);
    expect(messages).toEqual([
      containing(
        'web/src/api/gen/Role.ts: no @generated header in its first 5 lines',
      ),
      containing(
        'web/src/api/gen/User.ts: its @generated header names no source',
      ),
    ]);
  });

  test('a tree that holds no file fails', async () => {
    const made = await repo();
    const { messages } = await run(made, [
      { ...tree(), path: 'web/src/api/missing' },
    ]);
    expect(messages).toEqual([containing('web/src/api/missing holds no file')]);
  });

  test('regenerate changed: a generator that rewrites the tree fails', async () => {
    const made = await repo();
    await made.commit('source', {
      'crates/api/src/lib.rs': 'pub struct Alert { pub id: u32 }\n',
    });
    const rewrite = [
      process.execPath,
      '-e',
      `require('node:fs').writeFileSync('web/src/api/gen/Alert.ts', ${JSON.stringify(`${HEADER}export type Alert = { id: number };\n`)})`,
    ];
    const { messages, notices } = await run(made, [tree('changed', rewrite)]);
    expect(messages).toEqual([
      containing(
        'web/src/api/gen/Alert.ts: `' +
          rewrite.join(' ') +
          '` rewrote web/src/api/gen/Alert.ts',
      ),
    ]);
    expect(notices.join('\n')).toContain('ran `');
  });

  test('regenerate changed: a generator that leaves the tree as it is passes', async () => {
    const made = await repo();
    await made.commit('source', { 'crates/api/src/lib.rs': `${RUST}\n` });
    const same = [
      process.execPath,
      '-e',
      `require('node:fs').writeFileSync('web/src/api/gen/Alert.ts', ${JSON.stringify(ALERT)})`,
    ];
    expect((await run(made, [tree('changed', same)])).messages).toEqual([]);
  });

  test('regenerate changed: a failing generator fails with its output', async () => {
    const made = await repo();
    await made.commit('source', { 'crates/api/src/lib.rs': `${RUST}\n` });
    const failing = [
      process.execPath,
      '-e',
      'console.error("type drift"); process.exit(3)',
    ];
    const { messages } = await run(made, [tree('changed', failing)]);
    expect(messages).toEqual([
      containing('failed (exit 3) regenerating web/src/api/gen'),
    ]);
    expect(messages[0]).toContain('type drift');
  });

  test('regenerate changed does not run when nothing of the tree changed; never never runs', async () => {
    const made = await repo();
    expect((await run(made, [tree('changed')])).messages).toEqual([]);
    await made.commit('source', { 'crates/api/src/lib.rs': `${RUST}\n` });
    expect((await run(made, [tree('never')])).messages).toEqual([]);
    expect((await run(made, [tree('always')])).messages).toEqual([
      containing('failed (exit 9)'),
    ]);
  });

  test('no trees: green without reading the repo', async () => {
    const result = await checkGenerated('/nonexistent', [], {});
    expect(result.findings).toEqual([]);
  });
});

describe('headerProblem', () => {
  test('accepts @generated naming its source in the first lines, in any comment style', () => {
    for (const head of [
      HEADER,
      '#!/usr/bin/env node\n// @generated by ts-rs from Alert\n',
      '/* @generated from schema.graphql */\n',
      '<!-- @generated from docs/x.yaml -->\n',
      '# @generated from protocol/v1\n',
    ])
      expect(headerProblem(head)).toBeUndefined();
  });

  test('refuses a header below the first lines or without a source', () => {
    expect(headerProblem('a\nb\nc\nd\ne\n// @generated from x\n')).toContain(
      'no @generated header',
    );
    expect(headerProblem('/* @generated */\n')).toContain('names no source');
    expect(
      headerProblem(
        '// This file was generated by [ts-rs](https://github.com/Aleph-Alpha/ts-rs). Do not edit this file manually.\n',
      ),
    ).toContain('no @generated header');
  });
});
