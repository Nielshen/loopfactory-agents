/**
 * Release notes (docs/plan/build/step-14-domain-skills.md): the commits
 * since the previous `v*` tag that touched code which runs on a user's
 * machine or in their CI (`bin/`, `src/`, `hooks/`, `.github/workflows/`),
 * one list per area, then how to check the release: the plugin tree's
 * SHA-256 and the attestation.
 */
import { exec } from '../check/shared.ts';
import { TREE_FILE, sha256 } from './tree.ts';

const NOTE_AREAS: readonly string[] = [
  'bin',
  'src',
  'hooks',
  '.github/workflows',
];

export async function releaseNotes(options: NotesOptions): Promise<string> {
  const { root, tag, repo, treeList } = options;
  const previous = await previousTag(root, tag);
  const range = previous === undefined ? tag : `${previous}..${tag}`;
  const lines = [
    previous === undefined
      ? `Changes up to ${tag}, the first release, to the code that runs on your machine or in your CI:`
      : `Changes since ${previous} to the code that runs on your machine or in your CI:`,
  ];
  for (const area of NOTE_AREAS) {
    lines.push('', `### ${area}/`, '');
    const commits = await areaCommits(root, range, area);
    lines.push(
      ...(commits.length === 0
        ? ['No changes.']
        : commits.map((commit) => `- ${commit}`)),
    );
  }
  lines.push(
    '',
    '### Verify',
    '',
    `- SHA-256 of the plugin tree (the digest of \`${TREE_FILE}\`, which lists every file of ${tag}): \`${sha256(treeList)}\``,
    `- Provenance: \`gh attestation verify ${TREE_FILE} --repo ${repo}\``,
    `- A checkout of ${tag}: \`sha256sum -c ${TREE_FILE}\``,
    `- Pin the tag: \`/plugin marketplace add ${repo}#${tag}\``,
  );
  return `${lines.join('\n')}\n`;
}

/** The newest `v*` tag reachable from the tag's parent; `undefined` for a first release. */
export async function previousTag(
  root: string,
  tag: string,
): Promise<string | undefined> {
  const described = await exec(
    ['git', 'describe', '--tags', '--abbrev=0', '--match', 'v*', `${tag}^`],
    { cwd: root },
  );
  const found = described.stdout.trim();
  return described.code === 0 && found !== '' ? found : undefined;
}

async function areaCommits(
  root: string,
  range: string,
  area: string,
): Promise<string[]> {
  const log = await exec(
    ['git', 'log', '--no-merges', '--format=%s (%h)', range, '--', area],
    { cwd: root },
  );
  if (log.code !== 0)
    throw new Error(`git log ${range} failed: ${log.stderr.trim()}`);
  return log.stdout.split('\n').filter((line) => line !== '');
}

export interface NotesOptions {
  readonly root: string;
  readonly tag: string;
  /** `owner/name`, for the verify commands. */
  readonly repo: string;
  /** The content of the tree list, whose digest the notes print. */
  readonly treeList: string;
}
