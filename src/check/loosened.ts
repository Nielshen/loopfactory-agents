/**
 * Loosened base rules (docs/plan/coding-standards.md, section 4.4): `check`
 * prints every `loosen()` of the repo's root lint config with its reason on
 * each run, and fails when `oxlint.config.ts` weakens or drops a base rule,
 * option, category, plugin, ignore pattern or override without a justified
 * `loosen()` entry (`loosened-oxlint.ts`), or when Oxlint resolves the file
 * differently from what it says (`lint-config-resolved.ts`).
 *
 * Projects in another language add their toolchain module's loosenings
 * (`loosenings` in `src/toolchains/toolchain.ts`; for Rust every `allow` and
 * `expect` with its reason, and a lint lowered in `Cargo.toml` as a
 * finding), compared with the files of the project's shape.
 */
import { readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, posix, relative } from 'node:path';
import { configSection } from '../harness-config.ts';
import type { ProjectConfig } from '../harness-config.ts';
import { SHAPES_DIR } from '../harness-facts.ts';
import { shapedProjects } from '../shape.ts';
import type { ShapeName } from '../shape.ts';
import { toolchainsAt } from '../toolchains/index.ts';
import type { LooseningScan } from '../toolchains/toolchain.ts';
import { categoryRules, resolvedLintFindings } from './lint-config-resolved.ts';
import { loadLintConfig } from './lint-config.ts';
import { lintConfigFindings } from './loosened-oxlint.ts';
import { isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';
import { shapeFile } from './toolchain-config.ts';

const RULE = 'loosened';
const ALLOWED = 'allowed';

export async function checkLoosened(
  root: string,
  projects?: readonly ProjectConfig[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<RuleResult> {
  const lintConfig = await loadLintConfig(root);
  const own = loosenings(lintConfig);
  const lintFindings =
    lintConfig === undefined
      ? []
      : [
          ...lintConfigFindings(lintConfig, await categoryRules(root)),
          ...(await resolvedLintFindings(root, lintConfig)),
        ];
  const languages = await toolchainLoosenings(root, env, projects);
  return {
    rule: RULE,
    findings: [...lintFindings, ...languages.findings],
    notices: [...own, ...languages.notices],
  };
}

/** The loosenings the toolchain modules find in the projects (else the root). */
async function toolchainLoosenings(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  projects: readonly ProjectConfig[] = [
    { name: 'root', path: '.', stages: {} },
  ],
): Promise<{ notices: string[]; findings: Finding[] }> {
  const scans = projects.flatMap((project) =>
    toolchainsAt(join(root, project.path), project.shape).flatMap((toolchain) =>
      toolchain.loosenings === undefined
        ? []
        : [{ project, scan: toolchain.loosenings }],
    ),
  );
  if (scans.length === 0) return { notices: [], findings: [] };
  const shapes = new Map(
    shapedProjects({ projects: await configSection(root, 'projects') }).map(
      (entry) => [entry.path, entry.shape] as const,
    ),
  );
  const files = await repoFiles(root);
  const notices: string[] = [];
  const findings: Finding[] = [];
  for (const { project, scan } of scans) {
    const prefix = project.path === '.' ? '' : `${project.path}/`;
    const own = await readMatching(
      root,
      prefix,
      files
        .filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length)),
      scan,
    );
    // A file above the project but inside the repo is the repo's own: the
    // scan gets it by a relative path, so its closed set applies.
    const dir = join(root, project.path);
    for (const path of scan.outside?.(dir, env) ?? []) {
      const text = await readFile(path, 'utf8').catch(() => undefined);
      if (text !== undefined)
        own.set(path.startsWith(`${root}/`) ? relative(dir, path) : path, text);
    }
    const shown = (file: string): string =>
      file.startsWith('$')
        ? file
        : isAbsolute(file)
          ? outsidePath(root, file, env)
          : posix.normalize(`${prefix}${file}`);
    const shape = shapes.get(project.path);
    const shaped =
      shape === undefined
        ? new Map<string, string>()
        : await shapeFiles(shape, project.name, scan);
    const result = scan.scan(own, shaped, env);
    notices.push(...result.notices.map((notice) => `${prefix}${notice}`));
    findings.push(
      ...result.findings.map((finding) => ({
        ...finding,
        file: shown(finding.file),
      })),
    );
  }
  return { notices, findings };
}

/**
 * A file outside the project as a finding shows it: relative inside the
 * repo, else under `$CARGO_HOME` or `~`, so no user name reaches a pull
 * request that quotes the finding.
 */
function outsidePath(
  root: string,
  file: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (file.startsWith(`${root}/`)) return relative(root, file);
  for (const [name, set] of [
    ['$CARGO_HOME', env.CARGO_HOME],
    ['~', env.HOME],
  ] as const) {
    const dir = (set ?? '').replace(/\/+$/u, '');
    if (dir !== '' && file.startsWith(`${dir}/`))
      return `${name}/${file.slice(dir.length + 1)}`;
  }
  return file;
}

/** The project's files that the scan reads, by project-relative path. */
async function readMatching(
  root: string,
  prefix: string,
  paths: readonly string[],
  scan: LooseningScan,
): Promise<Map<string, string>> {
  const globs = scan.files.map((pattern) => new Bun.Glob(pattern));
  const wanted = paths.filter((path) => globs.some((glob) => glob.match(path)));
  return new Map(
    await Promise.all(
      wanted.map(
        async (path) =>
          [path, await readFile(join(root, prefix, path), 'utf8')] as const,
      ),
    ),
  );
}

/**
 * The shape's rendered project files that the scan reads, and the files of
 * its `allowed/` directory (a project may hold one as it is) under
 * `allowed/…`.
 */
async function shapeFiles(
  shape: ShapeName,
  app: string,
  scan: LooseningScan,
): Promise<Map<string, string>> {
  const globs = scan.files.map((pattern) => new Bun.Glob(pattern));
  const files = new Map<string, string>();
  const dir = join(SHAPES_DIR, shape, 'project');
  for await (const path of new Bun.Glob('**/*').scan({ cwd: dir, dot: true })) {
    const name = path.replace(/\.tmpl$/u, '');
    if (!globs.some((glob) => glob.match(name))) continue;
    const text = await shapeFile(shape, name, app);
    if (text !== undefined) files.set(name, text);
  }
  const allowed = join(SHAPES_DIR, shape, ALLOWED);
  const names = await readdir(allowed, { recursive: true }).catch(() => []);
  for (const name of names) {
    const text = await readFile(join(allowed, name), 'utf8').catch(
      () => undefined,
    );
    if (text !== undefined) files.set(`${ALLOWED}/${name}`, text);
  }
  return files;
}

/** One line per loosening, through `extends`. */
export function loosenings(config: unknown): string[] {
  if (!isRecord(config)) return [];
  const inherited = Array.isArray(config.extends)
    ? config.extends.flatMap((parent: unknown) => loosenings(parent))
    : [];
  const settings = isRecord(config.settings)
    ? config.settings.loopfactory
    : undefined;
  const own =
    isRecord(settings) && Array.isArray(settings.loosened)
      ? settings.loosened
      : [];
  return [
    ...inherited,
    ...own.filter(isRecord).map((entry) => {
      const files = Array.isArray(entry.files)
        ? ` in ${entry.files.map(String).join(', ')}`
        : '';
      return `${String(entry.rule)} loosened${files}: ${String(entry.reason)}`;
    }),
  ];
}
