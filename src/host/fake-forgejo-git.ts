/**
 * Test helper: the bare repos behind `fake-forgejo.ts`, changed as the server
 * changes them, by git's plumbing.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** A new bare repo `<root>/<name>.git` with one commit on `main`. */
export function bareRepo(root: string, name: string): BareRepo {
  const dir = join(root, `${name}.git`);
  const run = (args: readonly string[], input = ''): Ran => {
    const { exitCode, stdout } = Bun.spawnSync(
      ['git', '--git-dir', dir, ...args],
      { stdin: Buffer.from(input), stderr: 'ignore', env: ENV },
    );
    return { ok: exitCode === 0, out: stdout.toString().trim() };
  };
  const ok = (args: readonly string[], input?: string): string => {
    const { ok: worked, out } = run(args, input);
    if (!worked) throw new Error(`fake forgejo: git ${args.join(' ')}`);
    return out;
  };
  /** Moves `ref` to a new commit of `tree`. */
  const commit = (
    ref: string,
    tree: string,
    message: string,
    parents: readonly string[],
  ): string => {
    const on = parents.flatMap((parent) => ['-p', parent]);
    const sha = ok(['commit-tree', tree, ...on, '-m', message]);
    ok(['update-ref', `refs/heads/${ref}`, sha]);
    return sha;
  };
  const treeOf = (entries: string): string => ok(['mktree'], entries);
  const blob = (text: string, file: string): string =>
    `100644 blob ${ok(['hash-object', '-w', '--stdin'], text)}\t${file}\n`;
  mkdirSync(dir, { recursive: true });
  ok(['init', '--quiet', '--bare', '--initial-branch=main']);
  commit('main', treeOf(blob('# app\n', 'README.md')), 'initial commit', []);
  return {
    branches: () =>
      new Map(
        ok([
          'for-each-ref',
          '--format=%(refname:lstrip=2) %(objectname)',
          'refs/heads',
        ])
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => {
            const [branch = '', sha = ''] = line.split(' ');
            return [branch, sha] as const;
          }),
      ),
    addFile: (branch, from, file) => {
      const entries = `${ok(['ls-tree', from])}\n${blob(file, file)}`;
      return commit(branch, treeOf(entries), `feat: ${branch}`, [from]);
    },
    showPull: (number, sha) => {
      ok(['update-ref', `refs/pull/${number}/head`, sha]);
    },
    mergedTree: (base, head) => {
      const { ok: clean, out } = run([
        'merge-tree',
        '--write-tree',
        base,
        head,
      ]);
      return clean ? out : undefined;
    },
    squash: (branch, base, tree, message) =>
      commit(branch, tree, message, [base]),
    deleteBranch: (branch) => {
      ok(['update-ref', '-d', `refs/heads/${branch}`]);
    },
  };
}

const ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'forgejo',
  GIT_AUTHOR_EMAIL: 'forgejo@example.invalid',
  GIT_COMMITTER_NAME: 'forgejo',
  GIT_COMMITTER_EMAIL: 'forgejo@example.invalid',
};

export interface BareRepo {
  /** The commit of every branch. */
  readonly branches: () => Map<string, string>;
  /** Commits a new file named and filled `file` on `from` as `branch`. */
  readonly addFile: (branch: string, from: string, file: string) => string;
  readonly showPull: (number: number, sha: string) => void;
  /** The tree of a merge; undefined when it conflicts. */
  readonly mergedTree: (base: string, head: string) => string | undefined;
  readonly squash: (
    branch: string,
    base: string,
    tree: string,
    message: string,
  ) => string;
  readonly deleteBranch: (branch: string) => void;
}

interface Ran {
  readonly ok: boolean;
  readonly out: string;
}
