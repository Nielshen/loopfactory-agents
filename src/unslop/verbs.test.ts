import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { CLI_SCRIPT } from '../usage/cli-verbs.ts';
import { runVerbs, verbItems } from './verbs.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function commitOn(root: string, day: string): Promise<void> {
  await exec(['git', 'add', '-A'], { cwd: root });
  await exec(
    [
      'git',
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-qm',
      day,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${day}T12:00:00Z`,
        GIT_COMMITTER_DATE: `${day}T12:00:00Z`,
      },
    },
  );
}

describe('runVerbs', () => {
  test('reads run lines and run blocks of a workflow, never comments', () => {
    const workflow = [
      '# `loopfactory sweep` runs locally',
      'jobs:',
      '  release:',
      '    steps:',
      '      - name: Verify',
      '        run: bun run loopfactory release verify "$GITHUB_REF_NAME"',
      '      - run: |',
      '          bun run check',
      '          bunx loopfactory usage --days 7',
    ].join('\n');
    const scripts = new Map([
      ['loopfactory', CLI_SCRIPT],
      ['check', 'check'],
    ]);
    expect(runVerbs(workflow, scripts)).toEqual(['release', 'check', 'usage']);
  });

  test('joins a folded run block into one command', () => {
    const workflow = [
      '    steps:',
      '      - run: >-',
      '          bun run',
      '          loopfactory release notes',
      '          "$TAG"',
      '      - name: Next',
      '        run: >',
      '          bunx loopfactory',
      '          handoff --check',
    ].join('\n');
    const scripts = new Map([['loopfactory', CLI_SCRIPT]]);
    expect(runVerbs(workflow, scripts)).toEqual(['release', 'handoff']);
  });
});

describe('verbItems', () => {
  test('dates a verb by its first dispatch line, in either quote style, across a rename', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-unslop-verb-items-'));
    made.push(root);
    await exec(['git', 'init', '-q', '-b', 'main'], { cwd: root });
    await mkdir(join(root, 'src'));
    await writeFile(
      join(root, 'src/main.ts'),
      'if (verb === "slot") x();\nif (verb === \'sweep\') y();\n',
    );
    await commitOn(root, '2026-10-01');
    await exec(['git', 'mv', 'src/main.ts', 'src/cli.ts'], { cwd: root });
    await commitOn(root, '2026-12-01');
    const items = await verbItems(root);
    expect(items.filter((item) => item.shipped !== undefined)).toEqual([
      { target: 'verb:slot', shipped: '2026-10-01' },
      { target: 'verb:sweep', shipped: '2026-10-01' },
    ]);
  });
});
