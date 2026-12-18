import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPins, pinFindings } from './pins.ts';
import type { Pins } from './pins.ts';

const REPO = 'octo/loopfactory';
const SHA = 'c0ffee0'.padEnd(40, '1');
const HARNESS = { repo: REPO, version: '0.2.0' };

function pins(version: string, overrides: Partial<Pins> = {}): Pins {
  return {
    packagePin: version,
    plugin: { repo: REPO, ref: `v${version}` },
    workflow: { repo: REPO, sha: SHA, tag: `v${version}` },
    preset: { repo: REPO, ref: `v${version}` },
    lockedCommit: undefined,
    ...overrides,
  };
}

function messages(result: {
  findings: readonly { message: string }[];
}): string[] {
  return result.findings.map((finding) => finding.message);
}

describe('pins', () => {
  test('the registry release and three pins of the installed harness on its version and the tag’s commit are green', () => {
    const result = pinFindings(pins('0.2.0'), HARNESS, SHA);
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([]);
  });

  test('two harness versions among the pins are red', () => {
    expect(
      messages(
        pinFindings(
          pins('0.2.0', { preset: { repo: REPO, ref: 'v0.1.0' } }),
          HARNESS,
          SHA,
        ),
      ),
    ).toEqual([
      'the pins name different harness versions: package pin v0.2.0, plugin pin v0.2.0, workflow pin v0.2.0, preset tag v0.1.0; move them together',
    ]);
  });

  test('pins on another version than the installed one are red', () => {
    expect(
      messages(
        pinFindings(pins('0.2.0'), { ...HARNESS, version: '0.3.0' }, SHA),
      ),
    ).toEqual([
      'the pins name v0.2.0 but v0.3.0 is installed; run `bun install`',
    ]);
  });

  test('a pin on another repo than the installed harness is red', () => {
    expect(
      messages(
        pinFindings(
          pins('0.2.0', {
            plugin: { repo: 'fork/loopfactory', ref: 'v0.2.0' },
          }),
          HARNESS,
          SHA,
        ),
      ),
    ).toEqual([
      'the plugin pin names fork/loopfactory, not the installed harness octo/loopfactory',
    ]);
  });

  test('a package pin on a git tag is red: a release comes from the registry', () => {
    expect(
      messages(
        pinFindings(
          pins('0.2.0', { packagePin: `github:${REPO}#v0.2.0` }),
          HARNESS,
          SHA,
        ),
      ),
    ).toEqual([
      'the package pin names the git tag v0.2.0: pin the release from the registry, "@nielshen/loopfactory": "0.2.0"',
    ]);
  });

  test('a version range or a dist-tag is no package pin', () => {
    for (const packagePin of ['^0.2.0', '~0.2.0', 'latest', '0.2'])
      expect(
        messages(pinFindings(pins('0.2.0', { packagePin }), HARNESS, SHA)),
      ).toEqual([
        'no package pin on an exact X.Y.Z release or a full commit SHA of the harness',
      ]);
  });

  test('a registry release on another version than the other three is red', () => {
    expect(
      messages(
        pinFindings(pins('0.2.0', { packagePin: '0.1.0' }), HARNESS, SHA),
      ),
    ).toEqual([
      'the pins name different harness versions: package pin v0.1.0, plugin pin v0.2.0, workflow pin v0.2.0, preset tag v0.2.0; move them together',
    ]);
  });

  test('a SHA that is not the tag’s commit is red, though every tag agrees', () => {
    expect(
      messages(pinFindings(pins('0.2.0'), HARNESS, 'a'.repeat(40))),
    ).toEqual([
      'the workflow pin c0ffee011111 is not the commit of v0.2.0 (aaaaaaaaaaaa)',
    ]);
  });

  test('a missing pin and a short SHA are red', () => {
    expect(
      messages(
        pinFindings(
          pins('0.2.0', {
            plugin: undefined,
            workflow: { repo: REPO, sha: 'deadbee', tag: 'v0.2.0' },
          }),
          HARNESS,
          SHA,
        ),
      ),
    ).toEqual([
      'no plugin pin on a vX.Y.Z tag or a full commit SHA of the harness',
      'the workflow pin must be a full 40-character commit SHA',
    ]);
  });

  test('offline, the locked commit decides; without one the SHA is noted as unchecked', () => {
    expect(
      messages(
        pinFindings(
          pins('0.2.0', { lockedCommit: 'beef123' }),
          HARNESS,
          undefined,
        ),
      ),
    ).toEqual([
      'the workflow pin c0ffee011111 is not the locked harness commit beef123',
    ]);
    expect(
      pinFindings(
        pins('0.2.0', { lockedCommit: 'c0ffee0' }),
        HARNESS,
        undefined,
      ).findings,
    ).toEqual([]);
    expect(pinFindings(pins('0.2.0'), HARNESS, undefined).notices).toEqual([
      'the harness tag does not resolve here and bun.lock records no commit: workflow SHA unchecked',
    ]);
  });
});

describe('pins on a commit before the first tag', () => {
  const COMMIT = 'f00d'.padEnd(40, '2');
  const OTHER = 'beef'.padEnd(40, '3');

  function commitPins(overrides: Partial<Pins> = {}): Pins {
    return {
      packagePin: `github:${REPO}#${COMMIT}`,
      plugin: { repo: REPO, ref: COMMIT },
      workflow: { repo: REPO, sha: COMMIT, tag: undefined },
      preset: { repo: REPO, ref: COMMIT },
      lockedCommit: undefined,
      ...overrides,
    };
  }

  test('four pins on the same full commit SHA are green, with a notice that a release is preferred', () => {
    const result = pinFindings(commitPins(), HARNESS, undefined);
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([
      `the pins name commit ${COMMIT.slice(0, 12)}, not a release: a release is preferred once the harness has one`,
    ]);
  });

  test('pins on different commits are red', () => {
    expect(
      messages(
        pinFindings(
          commitPins({ preset: { repo: REPO, ref: OTHER } }),
          HARNESS,
          undefined,
        ),
      ),
    ).toEqual([
      `the pins name different harness commits: package pin ${COMMIT.slice(0, 12)}, plugin pin ${COMMIT.slice(0, 12)}, workflow pin ${COMMIT.slice(0, 12)}, preset tag ${OTHER.slice(0, 12)}; move them together`,
    ]);
  });

  test('a release in one pin and a commit in another are red', () => {
    for (const overrides of [
      { preset: { repo: REPO, ref: 'v0.2.0' } },
      { packagePin: '0.2.0' },
    ])
      expect(
        messages(pinFindings(commitPins(overrides), HARNESS, undefined)),
      ).toEqual([
        'the pins mix releases and commits: name the same release in all four, or the same full commit SHA',
      ]);
  });

  test('a short commit SHA is no pin', () => {
    expect(
      messages(
        pinFindings(
          commitPins({ packagePin: `github:${REPO}#${COMMIT.slice(0, 7)}` }),
          HARNESS,
          undefined,
        ),
      ),
    ).toEqual([
      'no package pin on an exact X.Y.Z release or a full commit SHA of the harness',
    ]);
  });

  test('the commit must be the one bun.lock installed', () => {
    expect(
      messages(
        pinFindings(
          commitPins({ lockedCommit: OTHER.slice(0, 7) }),
          HARNESS,
          undefined,
        ),
      ),
    ).toEqual([
      `the pins name commit ${COMMIT.slice(0, 12)} but bun.lock installed ${OTHER.slice(0, 7)}; run \`bun install\``,
    ]);
  });

  test('a product repo pinned to a commit in every file is green', async () => {
    const root = await productRepo(COMMIT, {
      devDependencies: { '@nielshen/loopfactory': `github:${REPO}#${COMMIT}` },
    });
    await writeFile(
      join(root, 'bun.lock'),
      `{\n  "packages": {\n    "@nielshen/loopfactory": ["@nielshen/loopfactory@github:${REPO}#${COMMIT.slice(0, 7)}", {}, "${REPO.replace('/', '-')}-${COMMIT.slice(0, 7)}"],\n  }\n}\n`,
    );
    const result = await checkPins(root, {
      harness: HARNESS,
      resolveTag: () => Promise.resolve(undefined),
    });
    expect(result.findings).toEqual([]);
    expect(result.notices).toHaveLength(1);
  });

  test('bun.lock on another commit than the scoped package pin is red', async () => {
    const root = await productRepo(COMMIT, {
      devDependencies: { '@nielshen/loopfactory': `github:${REPO}#${COMMIT}` },
    });
    await writeFile(
      join(root, 'bun.lock'),
      `"@nielshen/loopfactory": ["@nielshen/loopfactory@github:${REPO}#${OTHER.slice(0, 7)}"]\n`,
    );
    const result = await checkPins(root, {
      harness: HARNESS,
      resolveTag: () => Promise.resolve(undefined),
    });
    expect(messages(result)).toEqual([
      `the pins name commit ${COMMIT.slice(0, 12)} but bun.lock installed ${OTHER.slice(0, 7)}; run \`bun install\``,
    ]);
  });
});

describe('pins in a product repo', () => {
  test('the registry release with the plugin, workflow and preset on its tag is green', async () => {
    const root = await productRepo(
      SHA,
      {
        devDependencies: { '@nielshen/loopfactory': '0.2.0' },
      },
      'v0.2.0',
    );
    const result = await checkPins(root, {
      harness: HARNESS,
      resolveTag: () => Promise.resolve(SHA),
    });
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([]);
  });

  test('a product Bun older than the harness Bun is a warning, an equal or newer one is not', async () => {
    const pinned = async (
      packageManager: string,
    ): Promise<readonly string[]> => {
      const root = await productRepo(
        SHA,
        {
          devDependencies: { '@nielshen/loopfactory': '0.2.0' },
          packageManager,
        },
        'v0.2.0',
      );
      const result = await checkPins(root, {
        harness: { ...HARNESS, bunVersion: '1.4.5' },
        resolveTag: () => Promise.resolve(SHA),
      });
      expect(result.findings).toEqual([]);
      return result.notices;
    };
    expect(await pinned('bun@1.4.2')).toEqual([
      'the product pins Bun 1.4.2 (packageManager), older than the harness’s 1.4.5: move it up',
    ]);
    expect(await pinned('bun@1.10.0')).toEqual([]);
    expect(await pinned('bun@1.4.5')).toEqual([]);
  });

  test('the package under its old name is red, not silently no product', async () => {
    const root = await productRepo(
      SHA,
      {
        devDependencies: { loopfactory: `github:${REPO}#v0.2.0` },
      },
      'v0.2.0',
    );
    const result = await checkPins(root, {
      harness: HARNESS,
      resolveTag: () => Promise.resolve(SHA),
    });
    expect(messages(result)).toEqual([
      'the harness package is @nielshen/loopfactory from GitHub Packages: depend on it under that name, not "loopfactory" (docs/guides/install.md)',
    ]);
  });

  test('a repo without the package is no product', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-pins-'));
    await writeFile(join(root, 'package.json'), '{}');
    const result = await checkPins(root, { harness: HARNESS });
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([
      'no @nielshen/loopfactory dependency: not a product repo, no pins',
    ]);
  });
});

/**
 * A product repo whose plugin, workflow and preset pins name `tag`, the
 * workflow on `commit` (all three on `commit` when `tag` is undefined), with
 * `manifest` as its package.json.
 */
async function productRepo(
  commit: string,
  manifest: Record<string, unknown>,
  tag?: string,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-pins-'));
  const ref = tag ?? commit;
  const source =
    tag === undefined
      ? { source: 'github', repo: REPO, sha: commit }
      : { source: 'github', repo: REPO, ref: tag };
  await mkdir(join(root, '.claude'));
  await mkdir(join(root, '.github', 'workflows'), { recursive: true });
  await Promise.all([
    writeFile(join(root, 'package.json'), JSON.stringify(manifest)),
    writeFile(
      join(root, '.claude', 'settings.json'),
      JSON.stringify({ extraKnownMarketplaces: { loopfactory: { source } } }),
    ),
    writeFile(
      join(root, 'renovate.json'),
      JSON.stringify({ extends: [`github>${REPO}//renovate/default#${ref}`] }),
    ),
    writeFile(
      join(root, '.github', 'workflows', 'check.yml'),
      `jobs:\n  check:\n    uses: ${REPO}/.github/workflows/check.yml@${commit}${tag === undefined ? '' : ` # ${tag}`}\n`,
    ),
  ]);
  return root;
}
