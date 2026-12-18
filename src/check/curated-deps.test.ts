import { describe, expect, test } from 'bun:test';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { fixtureRepo } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import { checkCuratedDeps, parseCuratedConfig } from './curated-deps.ts';
import type { CuratedConfig } from './curated-deps.ts';
import { parseNpmList } from './curated-lists.ts';

/** Matches a string that holds `text`. */
function containing(text: string): string {
  return expect.stringContaining(text) as string;
}

const CRATES_TOML = `schema = 1

[[crate]]
name = "serde"
version = "=1.0.230"
features = ["derive"]

[[crate]]
name = "tokio"
default-features = false
features = ["rt"]

[[refused]]
name = "tokio"
features = ["net"]
instead = "the host's interfaces"
`;

const NPM_TOML = `schema = 1

[[package]]
name = "react"
use = "runtime"

[[package]]
name = "vite"
use = "dev"
`;

const LISTS = {
  'curated/crates.toml': CRATES_TOML,
  'curated/npm.toml': NPM_TOML,
};

function config(more: Partial<CuratedConfig> = {}): CuratedConfig {
  return { list: 'curated', paths: [], cargoRegistries: [], ...more };
}

async function findings(
  made: FixtureRepo,
  curated: CuratedConfig = config(),
  env: Record<string, string | undefined> = made.env,
): Promise<[string, string][]> {
  const result = await checkCuratedDeps(made.root, curated, env);
  return result.findings.map((finding) => [
    finding.file ?? '',
    finding.message,
  ]);
}

const member = (name: string, rest: string): string =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n${rest}`;

describe('curated-deps: the lists and the config', () => {
  test('a list of another schema or shape is refused', () => {
    expect(() => parseNpmList({ schema: 2 })).toThrow('schema must be 1');
    expect(() =>
      parseNpmList({ schema: 1, package: [{ name: 'x', use: 'test' }] }),
    ).toThrow('x.use must be "runtime" or "dev"');
  });

  test('the config takes a directory or an object', () => {
    expect(parseCuratedConfig(undefined)).toBeUndefined();
    expect(parseCuratedConfig('curated')).toEqual(config());
    expect(
      parseCuratedConfig({
        list: 'node_modules/loopfactory-kit/curated',
        paths: ['templates/**'],
        cargoRegistries: ['sparse+https://cargo.example.invalid/index/'],
        kitRegistry: 'https://npm.example.invalid/',
      }),
    ).toEqual({
      list: 'node_modules/loopfactory-kit/curated',
      paths: ['templates/**'],
      cargoRegistries: ['sparse+https://cargo.example.invalid/index/'],
      kitRegistry: 'https://npm.example.invalid/',
    });
    for (const bad of [
      '/abs',
      '../up',
      '',
      3,
      { list: 'x', paths: 'y' },
      { list: 'x', cargoRegistries: [1] },
      { list: 'x', kitRegistry: 'npm' },
    ])
      expect(() => parseCuratedConfig(bad)).toThrow('curated');
  });
});

describe('curated-deps on a repo', () => {
  test('without a list the rule passes', async () => {
    const made = await fixtureRepo('curated-off-', {
      'package.json': '{"dependencies":{"left-pad":"1.3.0"}}',
    });
    expect(
      (await checkCuratedDeps(made.root, undefined, made.env)).findings,
    ).toEqual([]);
  });

  test('both lists are read and validated, with no manifest in the repo', async () => {
    const made = await fixtureRepo('curated-lists-', {
      'curated/crates.toml': 'schema = 2\n',
    });
    expect(await findings(made)).toEqual([
      ['', 'curated/crates.toml: schema must be 1'],
      ['', containing('curated/npm.toml not found')],
    ]);
  });

  test('a glob that matches no manifest fails', async () => {
    const made = await fixtureRepo('curated-glob-', {
      ...LISTS,
      'templates/app/package.json': '{"dependencies":{"react":"19.3.1"}}',
    });
    expect(
      await findings(made, config({ paths: ['tempaltes/**', 'templates/**'] })),
    ).toEqual([
      [
        '',
        'curated.paths: tempaltes/** matches no Cargo.toml or package.json, so the list holds nothing there',
      ],
    ]);
  });

  test('npm manifests in scope are held, others are not', async () => {
    const made = await fixtureRepo('curated-npm-', {
      ...LISTS,
      'package.json': '{"devDependencies":{"oxlint":"1.0.0"}}',
      'app/package.json':
        '{"dependencies":{"react":"19.3.1","vite":"8.4.2","left-pad":"1"}}',
    });
    expect(await findings(made, config({ paths: ['app/**'] }))).toEqual([
      [
        'app/package.json',
        'dependencies: vite is curated for build and test only: move it to devDependencies, so it never ships',
      ],
      ['app/package.json', containing('left-pad is not on the curated list')],
    ]);
  });

  test('a kit registry must be what the scope resolves to', async () => {
    const registry = 'https://npm.example.invalid/';
    const made = await fixtureRepo('curated-scope-', {
      ...LISTS,
      'package.json': '{"dependencies":{"@loopfactory/tokens":"0.1.0"}}',
    });
    expect(await findings(made, config({ kitRegistry: registry }))).toEqual([
      [
        '',
        containing('neither bunfig.toml ([install.scopes]) nor .npmrc maps'),
      ],
    ]);
    await made.write({
      'bunfig.toml': `[install.scopes]\nloopfactory = { url = "${registry}" }\n`,
    });
    expect(await findings(made, config({ kitRegistry: registry }))).toEqual([]);
    await made.write({
      'bunfig.toml': '',
      '.npmrc': `@loopfactory:registry=${registry}\n`,
    });
    expect(await findings(made, config({ kitRegistry: registry }))).toEqual([]);
  });

  test('a Cargo workspace: members pass; git, outside path, unlisted crates and [features] fail', async () => {
    const outside = await realpath(await testTempDir('curated-outside-'));
    await mkdir(join(outside, 'src'), { recursive: true });
    await writeFile(join(outside, 'Cargo.toml'), member('vendored', ''));
    await writeFile(join(outside, 'src', 'lib.rs'), '');
    const made = await fixtureRepo('curated-cargo-', {
      ...LISTS,
      'Cargo.toml':
        '[workspace]\nmembers = ["crates/*"]\n\n[workspace.dependencies]\nserde = { version = "=1.0.230", features = ["derive"] }\n',
      'crates/domain/Cargo.toml': member('domain', '[dependencies]\n'),
      'crates/domain/src/lib.rs': '',
      'crates/app/Cargo.toml': member(
        'app',
        `[dependencies]\ndomain = { path = "../domain" }\nserde.workspace = true\nleftpad = "1"\nfoo = { git = "https://example.invalid/foo.git" }\ntokio = { version = "1", default-features = false, features = ["rt"] }\n\n[dev-dependencies]\nvendored = { path = "${outside}" }\n\n[features]\ndefault = ["tokio/net"]\n`,
      ),
      'crates/app/src/lib.rs': '',
    });
    expect(await findings(made, config(), process.env)).toEqual([
      ['crates/app/Cargo.toml', containing('foo: a git dependency')],
      [
        'crates/app/Cargo.toml',
        containing('leftpad is not on the curated list'),
      ],
      [
        'crates/app/Cargo.toml',
        containing('vendored: a path dependency outside the repo'),
      ],
      [
        'crates/app/Cargo.toml',
        "[features] default: tokio: feature net is refused: use the host's interfaces",
      ],
    ]);
  });

  test('another registry, [patch] and a source replacement fail', async () => {
    const made = await fixtureRepo('curated-sources-', {
      ...LISTS,
      'Cargo.toml': `${member(
        'app',
        '[dependencies]\nserde = { version = "=1.0.230", features = ["derive"], registry = "evil" }\n',
      )}\n[patch.crates-io]\nserde = { git = "https://example.invalid/serde.git" }\n`,
      'src/lib.rs': '',
      '.cargo/config.toml':
        '[registries.evil]\nindex = "sparse+https://evil.invalid/index/"\n\n[source.crates-io]\nreplace-with = "vendored"\n\n[source.vendored]\ndirectory = "vendor"\n',
    });
    expect(await findings(made, config(), process.env)).toEqual([
      ['Cargo.toml', containing('[patch.crates-io] swaps crates')],
      [
        'Cargo.toml',
        'serde: from sparse+https://evil.invalid/index/, a registry the curated list does not allow; only crates.io',
      ],
      [
        '.cargo/config.toml',
        containing('[source] swaps where crates come from'),
      ],
    ]);
  });

  test('[replace] fails, and so do patches where metadata fails', async () => {
    const made = await fixtureRepo('curated-replace-', {
      ...LISTS,
      'Cargo.toml': `${member('app', '')}\n[replace]\n"serde:1.0.230" = { git = "https://example.invalid/serde.git" }\n\n[patch.crates-io]\nserde = { git = "https://example.invalid/serde.git" }\n`,
      'src/lib.rs': '',
    });
    expect(await findings(made, config(), process.env)).toEqual([
      ['Cargo.toml', containing('cannot specify both [replace] and [patch]')],
      ['Cargo.toml', containing('[patch.crates-io] swaps crates')],
      ['Cargo.toml', containing('[replace] swaps crates')],
    ]);
  });

  test('metadata that cannot be read fails closed', async () => {
    const made = await fixtureRepo('curated-broken-', {
      ...LISTS,
      'Cargo.toml': member('app', '[dependencies]\nserde = \n'),
      'src/lib.rs': '',
    });
    expect(await findings(made, config(), process.env)).toEqual([
      ['Cargo.toml', containing('cargo metadata failed')],
    ]);
    const bin = await testTempDir('curated-fake-cargo-');
    await writeFile(join(bin, 'cargo'), '#!/bin/sh\necho not-json\n', {
      mode: 0o755,
    });
    expect(
      await findings(made, config(), {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
      }),
    ).toEqual([
      ['Cargo.toml', 'cargo metadata printed no workspace it could read'],
    ]);
  });
});
