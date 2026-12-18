/**
 * Test helper: a temp repo (`test-repo.ts`) whose `gh` is the fake of
 * `fake-gh.ts`, with pull requests kept in a JSON file. Nothing reaches
 * GitHub.
 */
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FakePr, FakeState } from './fake-gh.ts';
import { tempRepo } from './test-repo.ts';
import type { TempRepo } from './test-repo.ts';

export async function fakeGithub(
  prefix: string,
  options: { retarget?: boolean } = {},
): Promise<FakeGithub> {
  const repo = await tempRepo(prefix);
  const statePath = join(repo.root, 'gh-state.json');
  const state: FakeState = {
    origin: join(repo.root, 'origin.git'),
    prs: [],
    retarget: options.retarget ?? false,
  };
  await writeFile(statePath, JSON.stringify(state));
  await writeFile(`${statePath}.calls`, '');
  // Bun reads every parent of its working directory at start, and a temp
  // folder crowded with leftovers makes that cost up to seconds per call:
  // the fake starts in `/` and moves to the caller's directory itself.
  await writeFile(
    join(repo.root, 'bin', 'gh'),
    `#!/bin/sh\nFAKE_GH_CWD="$PWD"\nexport FAKE_GH_CWD\ncd / && exec "${process.execPath}" "${join(import.meta.dir, 'fake-gh.ts')}" "$@"\n`,
  );
  await chmod(join(repo.root, 'bin', 'gh'), 0o755);
  const env = { ...repo.env, FAKE_GH_STATE: statePath };
  const read = async (): Promise<FakeState> =>
    JSON.parse(await readFile(statePath, 'utf8')) as FakeState;
  return {
    ...repo,
    env,
    state: read,
    addPr: async (pr) => {
      const current = await read();
      const added: FakePr = {
        number: current.prs.length + 1,
        state: 'OPEN',
        ...pr,
      };
      await writeFile(
        statePath,
        JSON.stringify({ ...current, prs: [...current.prs, added] }),
      );
      return added.number;
    },
    update: async (patch) => {
      const current = await read();
      await writeFile(
        statePath,
        JSON.stringify({
          ...current,
          ...patch.state,
          prs: current.prs.map((pr) =>
            pr.number === patch.number ? { ...pr, ...patch.pr } : pr,
          ),
        }),
      );
    },
    calls: async () =>
      (await readFile(`${statePath}.calls`, 'utf8'))
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as string[]),
  };
}

export interface FakeGithub extends TempRepo {
  readonly state: () => Promise<FakeState>;
  readonly addPr: (
    pr: Pick<FakePr, 'title' | 'body' | 'baseRefName' | 'headRefName'> &
      Partial<
        Pick<
          FakePr,
          | 'isDraft'
          | 'isCrossRepository'
          | 'mergeStateStatus'
          | 'checks'
          | 'author'
          | 'pushedBy'
        >
      >,
  ) => Promise<number>;
  /** Changes one PR and the state-wide fields of the fake. */
  readonly update: (patch: {
    readonly number?: number;
    readonly pr?: Partial<FakePr>;
    readonly state?: Partial<Omit<FakeState, 'prs'>>;
  }) => Promise<void>;
  /** Every `gh` call's arguments, in order. */
  readonly calls: () => Promise<string[][]>;
}
