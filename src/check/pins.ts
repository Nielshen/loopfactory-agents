/**
 * The `pins` rule (docs/plan/inheritance.md, section 5): a product references
 * the installed harness at one release in four places, and all four name
 * the same version as the harness that is installed.
 *
 * - package pin: `"@nielshen/loopfactory": "X.Y.Z"` in `package.json`, the
 *   exact version from the GitHub Packages registry;
 * - plugin pin: the marketplace `repo` and `ref` in `.claude/settings.json`;
 * - workflow pin: `uses: <owner>/loopfactory-agents/.github/workflows/check.yml@<sha> # vX.Y.Z`
 *   in `.github/workflows/check.yml`: a full commit SHA, and the commit the
 *   tag resolves to (the harness's own git, else `git ls-remote`; offline,
 *   unchecked). Every job of a `.forgejo/workflows/check.yml` that calls it,
 *   by its full address or not, is held to the same; one that runs the
 *   installed harness itself needs no pin, and without a GitHub workflow
 *   beside it none is asked for. A call that cannot be read and a file that
 *   runs no check are red;
 * - preset tag: `github><owner>/loopfactory-agents//renovate/default#vX.Y.Z` in `renovate.json`.
 *
 * Before the harness has its first tag, a product pins a full commit SHA
 * instead: the package as `github:<owner>/loopfactory-agents#<sha>`, and the same
 * SHA in the other three (the plugin pin in the marketplace's `sha`, the
 * workflow pin without the tag comment), and the commit `bun.lock` records,
 * if any. The rule then passes with a notice that a release is preferred;
 * a release and a commit mixed are red, and so is a package pin on a git tag
 * (a release comes from the registry).
 *
 * A product whose `packageManager` pins an older Bun than the harness's gets
 * a notice: the harness is tested on its own Bun.
 *
 * A repo without the package pin is not a product (the harness itself): the
 * rule passes with a notice. One that still depends on the package under its
 * old name `loopfactory` is red.
 */
import { join } from 'node:path';
import {
  HARNESS_PACKAGE,
  harnessFacts,
  resolveHarnessTag,
} from '../harness-facts.ts';
import type { HarnessFacts } from '../harness-facts.ts';
import { forgejoPins } from './forgejo-pins.ts';
import type { ForgejoPins } from './forgejo-pins.ts';
import { isRecord } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'pins';
/** The marketplace and plugin name, and the package's name before the registry. */
const PLUGIN = 'loopfactory';
const WORKFLOW = '.github/workflows/check.yml';
const FORGEJO_WORKFLOW = '.forgejo/workflows/check.yml';
const TAG = /^v(\d+\.\d+\.\d+)$/;
const PACKAGE_PIN = /^github:([\w.-]+\/[\w.-]+)#(\S+)$/;
const REGISTRY_PIN = /^(\d+\.\d+\.\d+)$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const WORKFLOW_PIN =
  /uses:\s*([\w.-]+\/[\w.-]+)\/\.github\/workflows\/check\.yml@([0-9a-f]+)(?:[ \t]*#[ \t]*(v\S+))?/;
const PRESET = /^github>([\w.-]+\/[\w.-]+)\/\/renovate\/default#(\S+)$/;
/** The lock names the package as its manifest does: the scoped name, or `loopfactory` on a commit before it. */
const LOCKED_COMMIT = new RegExp(
  `"(?:${HARNESS_PACKAGE.replace('/', '\\/')}|${PLUGIN})@github:[^#"]+#([0-9a-f]{7,40})"`,
);

export async function checkPins(
  root: string,
  options: PinOptions = {},
): Promise<RuleResult> {
  const pins = await readPins(root);
  if (pins.packagePin === undefined && pins.legacyPackage)
    return {
      rule: RULE,
      findings: [
        {
          file: 'package.json',
          message: `the harness package is ${HARNESS_PACKAGE} from GitHub Packages: depend on it under that name, not "${PLUGIN}" (docs/guides/install.md)`,
        },
      ],
      notices: [],
    };
  if (pins.packagePin === undefined)
    return {
      rule: RULE,
      findings: [],
      notices: [
        `no ${HARNESS_PACKAGE} dependency: not a product repo, no pins`,
      ],
    };
  const harness = options.harness ?? (await harnessFacts());
  const resolve = options.resolveTag ?? resolveHarnessTag;
  const result = pinFindings(pins, harness, await resolve(harness));
  const bun = bunNotice(pins.bunVersion, harness.bunVersion);
  const forgejo = (pins.forgejo?.notices ?? []).map(
    (notice) => `${FORGEJO_WORKFLOW}: ${notice}`,
  );
  return {
    ...result,
    notices: [
      ...result.notices,
      ...forgejo,
      ...(bun === undefined ? [] : [bun]),
    ],
  };
}

/** A notice when the product's Bun is older than the harness's; undefined otherwise. */
function bunNotice(
  product: string | undefined,
  harness: string | undefined,
): string | undefined {
  if (product === undefined || harness === undefined) return undefined;
  const parts = (version: string): number[] =>
    version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [mine, theirs] = [parts(product), parts(harness)];
  for (
    let index = 0;
    index < Math.max(mine.length, theirs.length);
    index += 1
  ) {
    const difference = (mine[index] ?? 0) - (theirs[index] ?? 0);
    if (difference > 0) return undefined;
    if (difference < 0)
      return `the product pins Bun ${product} (packageManager), older than the harness’s ${harness}: move it up`;
  }
  return undefined;
}

/** The findings for a set of pins against the installed harness and the commit of its tag. */
export function pinFindings(
  pins: Pins,
  harness: Pick<HarnessFacts, 'repo' | 'version'>,
  tagCommit: string | undefined,
): RuleResult {
  const packagePin = packageRef(pins.packagePin);
  const named: [string, string, string | undefined, string | undefined][] = [
    ['package.json', 'package pin', packagePin.repo, packagePin.ref],
    [
      '.claude/settings.json',
      'plugin pin',
      pins.plugin?.repo,
      pins.plugin?.ref,
    ],
    ...workflowPins(pins).map(({ file, what, pin }): (typeof named)[number] => [
      file,
      what,
      pin?.repo,
      pin?.tag ?? pin?.sha,
    ]),
    ['renovate.json', 'preset tag', pins.preset?.repo, pins.preset?.ref],
  ];
  const findings: Finding[] = (pins.forgejo?.problems ?? []).map((problem) => ({
    file: FORGEJO_WORKFLOW,
    message: `the check workflow ${problem}`,
  }));
  if (packagePin.gitTag !== undefined)
    findings.push({
      file: 'package.json',
      message: `the package pin names the git tag ${packagePin.gitTag}: pin the release from the registry, "${HARNESS_PACKAGE}": "${packagePin.gitTag.slice(1)}"`,
    });
  const versions = new Map<string, string>();
  const commits = new Map<string, string>();
  for (const [file, what, repo, ref] of named) {
    const version = tagVersion(ref);
    if (version !== undefined) versions.set(what, version);
    else if (ref !== undefined && FULL_SHA.test(ref)) commits.set(what, ref);
    else
      findings.push({
        file,
        message:
          what === 'package pin'
            ? 'no package pin on an exact X.Y.Z release or a full commit SHA of the harness'
            : `no ${what} on a vX.Y.Z tag or a full commit SHA of the harness`,
      });
    if (repo !== undefined && repo !== harness.repo)
      findings.push({
        file,
        message: `the ${what} names ${repo}, not the installed harness ${harness.repo}`,
      });
  }
  if (versions.size > 0 && commits.size > 0)
    return {
      rule: RULE,
      findings: [
        ...findings,
        {
          message:
            'the pins mix releases and commits: name the same release in all four, or the same full commit SHA',
        },
      ],
      notices: [],
    };
  if (commits.size > 0) {
    const pinned = commitFindings(commits, pins.lockedCommit);
    return {
      rule: RULE,
      findings: [...findings, ...pinned.findings],
      notices: pinned.notices,
    };
  }
  findings.push(...versionFindings(versions, harness.version));
  const checked = workflowPins(pins).map((named) =>
    shaCheck(named, pins.lockedCommit, tagCommit),
  );
  return {
    rule: RULE,
    findings: [...findings, ...checked.flatMap((entry) => entry.findings)],
    notices: [...new Set(checked.flatMap((entry) => entry.notices))],
  };
}

/** The workflow pins a repo must have (GitHub's, unless only Forgejo runs its check) or has (Forgejo's). */
function workflowPins(pins: Pins): NamedWorkflowPin[] {
  const { workflow, forgejo } = pins;
  const named: NamedWorkflowPin[] = [];
  if (forgejo?.only !== true)
    named.push({ file: WORKFLOW, what: 'workflow pin', pin: workflow });
  for (const { job, pin } of forgejo?.calls ?? [])
    named.push({
      file: FORGEJO_WORKFLOW,
      what: `Forgejo workflow pin (job ${job})`,
      pin,
    });
  return named;
}

/** Pins on a commit: one SHA in every pin, the one bun.lock installed. */
function commitFindings(
  commits: ReadonlyMap<string, string>,
  lockedCommit: string | undefined,
): { findings: Finding[]; notices: string[] } {
  const distinct = [...new Set(commits.values())];
  const pinned = distinct[0] ?? '';
  if (distinct.length > 1)
    return {
      findings: [
        {
          message: `the pins name different harness commits: ${[...commits].map(([what, sha]) => `${what} ${sha.slice(0, 12)}`).join(', ')}; move them together`,
        },
      ],
      notices: [],
    };
  if (lockedCommit !== undefined && !pinned.startsWith(lockedCommit))
    return {
      findings: [
        {
          file: 'package.json',
          message: `the pins name commit ${pinned.slice(0, 12)} but bun.lock installed ${lockedCommit}; run \`bun install\``,
        },
      ],
      notices: [],
    };
  return {
    findings: [],
    notices: [
      `the pins name commit ${pinned.slice(0, 12)}, not a release: a release is preferred once the harness has one`,
    ],
  };
}

function versionFindings(
  versions: ReadonlyMap<string, string>,
  installed: string,
): Finding[] {
  const distinct = new Set(versions.values());
  const pinned = [...distinct][0];
  if (distinct.size > 1)
    return [
      {
        message: `the pins name different harness versions: ${[...versions].map(([what, version]) => `${what} v${version}`).join(', ')}; move them together`,
      },
    ];
  if (pinned !== undefined && pinned !== installed)
    return [
      {
        file: 'package.json',
        message: `the pins name v${pinned} but v${installed} is installed; run \`bun install\``,
      },
    ];
  return [];
}

/** The SHA of a workflow pin: full length, and the tag's commit (else the locked one). */
function shaCheck(
  { file, what, pin }: NamedWorkflowPin,
  lockedCommit: string | undefined,
  tagCommit: string | undefined,
): { findings: Finding[]; notices: string[] } {
  if (pin === undefined) return { findings: [], notices: [] };
  const { sha } = pin;
  if (sha.length !== 40)
    return {
      findings: [
        {
          file,
          message: `the ${what} must be a full 40-character commit SHA`,
        },
      ],
      notices: [],
    };
  if (tagCommit !== undefined)
    return sha === tagCommit
      ? { findings: [], notices: [] }
      : {
          findings: [
            {
              file,
              message: `the ${what} ${sha.slice(0, 12)} is not the commit of ${pin.tag ?? 'its tag'} (${tagCommit.slice(0, 12)})`,
            },
          ],
          notices: [],
        };
  if (lockedCommit === undefined)
    return {
      findings: [],
      notices: [
        'the harness tag does not resolve here and bun.lock records no commit: workflow SHA unchecked',
      ],
    };
  return sha.startsWith(lockedCommit)
    ? { findings: [], notices: [] }
    : {
        findings: [
          {
            file,
            message: `the ${what} ${sha.slice(0, 12)} is not the locked harness commit ${lockedCommit}`,
          },
        ],
        notices: [],
      };
}

/** The four pins and the locked commit, as the repo states them. */
export async function readPins(root: string): Promise<Pins> {
  const [manifest, settings, renovate, workflow, forgejo, lock] =
    await Promise.all([
      readJson(join(root, 'package.json')),
      readJson(join(root, '.claude', 'settings.json')),
      readJson(join(root, 'renovate.json')),
      readWorkflowPin(root),
      readForgejoPins(root),
      readText(join(root, 'bun.lock')),
    ]);
  return {
    packagePin: dependency(manifest, HARNESS_PACKAGE),
    legacyPackage: dependency(manifest, PLUGIN) !== undefined,
    plugin: marketplacePin(settings),
    workflow,
    ...(forgejo === undefined ? {} : { forgejo }),
    preset: presetPin(renovate),
    bunVersion: bunOf(manifest),
    lockedCommit:
      lock === undefined ? undefined : LOCKED_COMMIT.exec(lock)?.[1],
  };
}

/** The CI stub's call of the reusable check: harness repo, commit and the tag in its comment. */
export async function readWorkflowPin(
  root: string,
): Promise<WorkflowPin | undefined> {
  const text = await readText(join(root, WORKFLOW));
  const match = text === undefined ? undefined : WORKFLOW_PIN.exec(text);
  if (match === null || match === undefined) return undefined;
  const [, repo = '', sha = '', tag] = match;
  return { repo, sha, tag };
}

/** What Forgejo's check workflow says; undefined without the file. */
async function readForgejoPins(root: string): Promise<Pins['forgejo']> {
  const text = await readText(join(root, FORGEJO_WORKFLOW));
  if (text === undefined) return undefined;
  return {
    ...forgejoPins(text),
    only: !(await Bun.file(join(root, WORKFLOW)).exists()),
  };
}

/** The Bun version of `packageManager: "bun@X.Y.Z"`; undefined for another or none. */
function bunOf(manifest: unknown): string | undefined {
  const pin = isRecord(manifest) ? manifest.packageManager : undefined;
  return typeof pin === 'string' ? /^bun@(\S+)$/.exec(pin)?.[1] : undefined;
}

function dependency(manifest: unknown, name: string): string | undefined {
  if (!isRecord(manifest)) return undefined;
  for (const field of ['devDependencies', 'dependencies']) {
    const deps = manifest[field];
    const pin = isRecord(deps) ? deps[name] : undefined;
    if (typeof pin === 'string') return pin;
  }
  return undefined;
}

function marketplacePin(settings: unknown): RepoRef | undefined {
  const marketplaces = isRecord(settings)
    ? settings.extraKnownMarketplaces
    : undefined;
  const entry = isRecord(marketplaces) ? marketplaces[PLUGIN] : undefined;
  const source = isRecord(entry) ? entry.source : undefined;
  if (!isRecord(source)) return undefined;
  const tag = typeof source.ref === 'string' ? source.ref : undefined;
  const ref =
    tag !== undefined && TAG.test(tag)
      ? tag
      : typeof source.sha === 'string'
        ? source.sha
        : tag;
  if (ref === undefined) return undefined;
  return {
    ...(typeof source.repo === 'string' ? { repo: source.repo } : {}),
    ref,
  };
}

function presetPin(renovate: unknown): RepoRef | undefined {
  const extendsList = isRecord(renovate) ? renovate.extends : undefined;
  if (!Array.isArray(extendsList)) return undefined;
  for (const entry of extendsList) {
    if (typeof entry !== 'string') continue;
    const match = PRESET.exec(entry);
    if (match?.[1] !== undefined && match[2] !== undefined)
      return { repo: match[1], ref: match[2] };
  }
  return undefined;
}

/**
 * The package pin as a repo and ref: an exact release `X.Y.Z` as the ref
 * `vX.Y.Z` (no repo: the registry names none), a git pin as its repo and
 * ref; one on a tag also as `gitTag`, which is red.
 */
function packageRef(pin: string | undefined): {
  readonly repo?: string;
  readonly ref?: string;
  readonly gitTag?: string;
} {
  const release = REGISTRY_PIN.exec(pin ?? '')?.[1];
  if (release !== undefined) return { ref: `v${release}` };
  const [, repo, ref] = PACKAGE_PIN.exec(pin ?? '') ?? [];
  if (repo === undefined || ref === undefined) return {};
  return TAG.test(ref) ? { repo, ref, gitTag: ref } : { repo, ref };
}

function tagVersion(ref: string | undefined): string | undefined {
  return ref === undefined ? undefined : TAG.exec(ref)?.[1];
}

async function readJson(path: string): Promise<unknown> {
  const text = await readText(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function readText(path: string): Promise<string | undefined> {
  const file = Bun.file(path);
  return (await file.exists()) ? file.text() : undefined;
}

export interface Pins {
  /** The dependency spec of `@nielshen/loopfactory`, e.g. `0.1.0` or `github:owner/loopfactory-agents#<sha>`. */
  readonly packagePin: string | undefined;
  /** The repo still depends on the package under its old name `loopfactory`. */
  readonly legacyPackage?: boolean;
  readonly plugin: RepoRef | undefined;
  readonly workflow: WorkflowPin | undefined;
  /** Forgejo's check workflow, when there is one; `only` without one for GitHub. */
  readonly forgejo?: ForgejoPins & { readonly only: boolean };
  readonly preset: RepoRef | undefined;
  /** The harness commit bun.lock resolved the package pin to, possibly abbreviated. */
  readonly lockedCommit: string | undefined;
  /** The Bun of the product's `packageManager`. */
  readonly bunVersion?: string | undefined;
}

interface NamedWorkflowPin {
  readonly file: string;
  readonly what: string;
  readonly pin: WorkflowPin | undefined;
}

export interface WorkflowPin {
  readonly repo: string;
  readonly sha: string;
  /** The tag in the comment after the SHA; undefined on a pin to a commit. */
  readonly tag: string | undefined;
}

interface RepoRef {
  /** `owner/name`; undefined when the file does not say. */
  readonly repo?: string;
  /** A tag or a commit SHA (the marketplace's `sha` when its `ref` is no tag). */
  readonly ref: string;
}

interface PinOptions {
  readonly harness?: Pick<HarnessFacts, 'repo' | 'version'> &
    Partial<Pick<HarnessFacts, 'bunVersion'>>;
  readonly resolveTag?: (
    harness: Pick<HarnessFacts, 'repo' | 'version'>,
  ) => Promise<string | undefined>;
}
