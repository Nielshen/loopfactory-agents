/**
 * The config test for restricted imports (spec 3.15), shipped so a product
 * can run it for each workspace config:
 *
 *   test('lint config', async () => {
 *     expect(await verifyLintConfig('oxlint.config.ts')).toEqual([]);
 *   });
 *
 * It asserts that a forbidden import is still reported in a source file and
 * in a test file, that the layer rule still fires where layers are
 * configured, and that every override of `no-restricted-imports` carries all
 * base entries. It writes probe files under the workspace's `src/` and
 * removes them again.
 */
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { globWithin } from '../../config/oxlint-helpers.ts';
import { exec, isRecord, toolBin, tsgolintPath } from '../check/shared.ts';

const PROBE = 'lf-config-probe';
const RESTRICTED = 'no-restricted-imports';
const LAYERS = 'loopfactory/layer-imports';
/** A glob that only matches test files. */
const TEST_GLOB = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The problems of the lint config at `configPath`; empty when it is sound. */
export async function verifyLintConfig(configPath: string): Promise<string[]> {
  // The real path: Oxlint matches override globs against canonical paths.
  const path = realpathSync(resolve(configPath));
  const loaded: unknown = await import(path);
  const config = isRecord(loaded) ? loaded.default : undefined;
  const flat = flatten(config);
  const problems = overrideProblems(flat);
  const workspace = dirname(path);
  const restricted = flat.settings.flatMap((settings) => settings.restricted);
  const probes: Probe[] = [];
  const sourceImport = probeImport(restricted, false);
  const testImport = probeImport(restricted, true);
  if (sourceImport !== undefined)
    probes.push({
      file: `src/${PROBE}.ts`,
      text: sourceImport,
      rule: RESTRICTED,
    });
  if (testImport !== undefined)
    probes.push({
      file: `src/${PROBE}.test.ts`,
      text: testImport,
      rule: RESTRICTED,
    });
  for (const zone of flat.settings.flatMap((settings) => settings.zones)) {
    const directory = zone.files
      .find((glob) => glob.endsWith('/**'))
      ?.slice(0, -2);
    if (directory === undefined) continue;
    const zoneSource = probeImport(zone.restricted, false);
    const zoneTest = probeImport(zone.restricted, true);
    if (zoneSource !== undefined)
      probes.push({
        file: `${directory}${PROBE}.ts`,
        text: zoneSource,
        rule: RESTRICTED,
      });
    if (zoneTest !== undefined)
      probes.push({
        file: `${directory}${PROBE}.test.ts`,
        text: zoneTest,
        rule: RESTRICTED,
      });
  }
  const layers = layerProbe(flat.rules[LAYERS]);
  if (layers !== undefined)
    probes.push({
      file: `src/${layers.layer}/${PROBE}.ts`,
      text: `import '${layers.target}/${PROBE}';\n`,
      rule: 'layer-imports',
    });
  for (const { file, text, rule } of probes)
    problems.push(...(await probe(workspace, path, file, text, rule)));
  return problems;
}

/** Every override that sets `no-restricted-imports` must carry the base entries it may not drop. */
function overrideProblems(flat: FlatConfig): string[] {
  const base = entries(flat.rules[RESTRICTED]);
  const scopes = flat.settings.flatMap((settings) => settings.restricted);
  const problems: string[] = [];
  for (const override of flat.overrides) {
    if (!(RESTRICTED in override.rules)) continue;
    const present = new Set(entries(override.rules[RESTRICTED]));
    for (const entry of base) {
      if (present.has(entry)) continue;
      const scope = scopes.find(
        (restriction) => JSON.stringify(restriction.entry) === entry,
      );
      const ownerFiles = scope?.exceptIn;
      const mayDrop =
        (scope?.productOnly === true &&
          override.files.every((glob) => TEST_GLOB.test(glob))) ||
        (ownerFiles !== undefined &&
          override.files.every((glob) =>
            ownerFiles.some(
              (owner) => glob === owner || globWithin(glob, owner),
            ),
          ));
      if (!mayDrop)
        problems.push(
          `override for ${override.files.join(', ')} drops the base entry ${entry} of ${RESTRICTED}`,
        );
    }
  }
  return problems;
}

/** The base entries of a `no-restricted-imports` setting, each as JSON text. */
function entries(setting: unknown): string[] {
  const options: unknown = Array.isArray(setting) ? setting[1] : undefined;
  if (!isRecord(options)) return [];
  const paths: unknown[] = Array.isArray(options.paths) ? options.paths : [];
  const patterns: unknown[] = Array.isArray(options.patterns)
    ? options.patterns
    : [];
  return [...paths, ...patterns].map((entry) => JSON.stringify(entry));
}

/** An import that a restriction forbids, for a source file or a test file. */
function probeImport(
  restricted: readonly Scope[],
  inTest: boolean,
): string | undefined {
  for (const { entry, productOnly, exceptIn } of restricted) {
    if (
      (inTest && productOnly === true) ||
      exceptIn !== undefined ||
      !isRecord(entry)
    )
      continue;
    const specifier =
      typeof entry.name === 'string'
        ? entry.name
        : Array.isArray(entry.group) && typeof entry.group[0] === 'string'
          ? entry.group[0].replaceAll('**', PROBE).replaceAll('*', PROBE)
          : undefined;
    if (specifier === undefined) continue;
    const names = Array.isArray(entry.importNames)
      ? entry.importNames.map(String)
      : [];
    const binding =
      names.length === 0 || names[0] === 'default'
        ? 'probe'
        : `{ ${names[0] ?? 'probe'} as probe }`;
    return `import ${binding} from '${specifier}';\nexport { probe };\n`;
  }
  return undefined;
}

/** A layer with a banned layer, for the layer probe. */
function layerProbe(
  setting: unknown,
): { layer: string; target: string } | undefined {
  const options: unknown = Array.isArray(setting) ? setting[1] : undefined;
  if (!isRecord(options) || !isRecord(options.layers)) return undefined;
  for (const [layer, banned] of Object.entries(options.layers))
    if (Array.isArray(banned) && typeof banned[0] === 'string')
      return { layer, target: banned[0] };
  return undefined;
}

/** Writes a probe file, lints it with the config and expects a report of `rule`. */
async function probe(
  workspace: string,
  config: string,
  file: string,
  text: string,
  rule: string,
): Promise<string[]> {
  const path = join(workspace, file);
  const directory = dirname(path);
  const madeDirectory = !existsSync(directory);
  await mkdir(directory, { recursive: true });
  await writeFile(path, text);
  try {
    const result = await exec(
      [
        process.execPath,
        toolBin('oxlint', 'oxlint'),
        '-c',
        config,
        '--format=json',
        file,
      ],
      {
        cwd: workspace,
        env: { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
      },
    );
    return result.stdout.includes(`(${rule})`)
      ? []
      : [`${rule} no longer reports a forbidden import in ${file}`];
  } finally {
    await rm(madeDirectory ? directory : path, {
      recursive: true,
      force: true,
    });
  }
}

/** Root rules, overrides and loopfactory settings, through `extends` in order. */
function flatten(config: unknown): FlatConfig {
  const flat: FlatConfig = { rules: {}, overrides: [], settings: [] };
  if (!isRecord(config)) return flat;
  const parents: unknown[] = Array.isArray(config.extends)
    ? config.extends
    : [];
  for (const parent of parents) {
    const inherited = flatten(parent);
    Object.assign(flat.rules, inherited.rules);
    flat.overrides.push(...inherited.overrides);
    flat.settings.push(...inherited.settings);
  }
  if (isRecord(config.rules)) Object.assign(flat.rules, config.rules);
  for (const override of Array.isArray(config.overrides)
    ? config.overrides
    : [])
    if (isRecord(override) && isRecord(override.rules))
      flat.overrides.push({
        files: Array.isArray(override.files) ? override.files.map(String) : [],
        rules: override.rules,
      });
  const settings = isRecord(config.settings)
    ? config.settings.loopfactory
    : undefined;
  if (isRecord(settings))
    flat.settings.push({
      restricted: Array.isArray(settings.restricted)
        ? settings.restricted.filter(isRecord).map(toScope)
        : [],
      zones: (Array.isArray(settings.zones) ? settings.zones : [])
        .filter(isRecord)
        .map((zone) => ({
          files: Array.isArray(zone.files) ? zone.files.map(String) : [],
          restricted: Array.isArray(zone.restricted)
            ? zone.restricted.filter(isRecord).map(toScope)
            : [],
        })),
    });
  return flat;
}

function toScope(record: Record<string, unknown>): Scope {
  return {
    entry: record.entry,
    ...(record.productOnly === true ? { productOnly: true } : {}),
    ...(Array.isArray(record.exceptIn)
      ? { exceptIn: record.exceptIn.map(String) }
      : {}),
  };
}

interface FlatConfig {
  readonly rules: Record<string, unknown>;
  readonly overrides: {
    readonly files: readonly string[];
    readonly rules: Record<string, unknown>;
  }[];
  readonly settings: {
    readonly restricted: readonly Scope[];
    readonly zones: readonly {
      readonly files: readonly string[];
      readonly restricted: readonly Scope[];
    }[];
  }[];
}

interface Scope {
  readonly entry: unknown;
  readonly productOnly?: boolean;
  readonly exceptIn?: readonly string[];
}

interface Probe {
  readonly file: string;
  readonly text: string;
  readonly rule: string;
}
