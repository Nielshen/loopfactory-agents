/**
 * The change model of the architecture map and its markdown section: the
 * changed units grouped by part, the parts each unit imports (new ones
 * marked), the files often changed together with the changed ones, and the
 * hotspots among the changed functions. Pure: the I/O lives in
 * `src/architecture.ts`.
 */
import type { BlastRadius } from '../blast-radius.ts';
import { compare } from '../quality/git.ts';
import type { FileChange, ImportLines } from '../quality/git.ts';
import {
  docRefs,
  importSpecifiers,
  ownerOf,
  resolveImport,
  unitOf,
} from './parts.ts';
import type { Edge, Layout, SystemGraph, Unit } from './parts.ts';

const DEFAULT_MAX_UNITS = 8;

export function buildChangeModel(input: ModelInput): ChangeModel {
  const maxUnits = input.maxUnitsPerOwner ?? DEFAULT_MAX_UNITS;
  const groups = new Map<string, { unit: Unit; files: FileChange[] }>();
  const nonCode: FileChange[] = [];
  for (const change of input.changes) {
    const unit = unitOf(change.path, input.layout);
    if (unit === undefined) {
      nonCode.push(change);
      continue;
    }
    const group = groups.get(unit.id) ?? { unit, files: [] };
    group.files.push(change);
    groups.set(unit.id, group);
  }
  const byOwner = new Map<string, UnitChange[]>();
  for (const { unit, files } of groups.values()) {
    const list = byOwner.get(unit.owner) ?? [];
    list.push(
      unitChange(
        unit,
        files.toSorted((a, b) => compare(a.path, b.path)),
        input,
      ),
    );
    byOwner.set(unit.owner, list);
  }
  const units: UnitChange[] = [];
  const hidden: Record<string, number> = {};
  for (const node of input.system.nodes) {
    const list = (byOwner.get(node.id) ?? []).toSorted(
      (a, b) =>
        b.added + b.removed - (a.added + a.removed) ||
        compare(a.unit.label, b.unit.label),
    );
    units.push(...list.slice(0, maxUnits));
    if (list.length > maxUnits) hidden[node.id] = list.length - maxUnits;
  }
  const baseEdges = new Set(input.baseSystem.edges.map(edgeKey));
  return {
    system: input.system,
    newSystemEdges: input.system.edges.filter(
      (edge) => !baseEdges.has(edgeKey(edge)),
    ),
    touched: [...byOwner.keys()].toSorted(compare),
    units,
    hidden,
    nonCode: nonCode.toSorted((a, b) => compare(a.path, b.path)),
  };
}

/** Files that changed together with a changed file in most of its recent commits. */
export function couplingCandidates(
  commits: readonly (readonly string[])[],
  changed: readonly string[],
  options: CouplingOptions = {},
): Coupling[] {
  const minCount = options.minCount ?? 3;
  const minScore = options.minScore ?? 0.5;
  const maxCommitSize = options.maxCommitSize ?? 30;
  const history = commits
    .filter((files) => files.length <= maxCommitSize)
    .map((files) => new Set(files));
  const changedSet = new Set(changed);
  const result: Coupling[] = [];
  for (const file of changedSet) {
    const withFile = history.filter((files) => files.has(file));
    const partners = new Map<string, number>();
    for (const files of withFile)
      for (const partner of files)
        if (partner !== file && !changedSet.has(partner))
          partners.set(partner, (partners.get(partner) ?? 0) + 1);
    for (const [partner, count] of partners) {
      const ratio = count / withFile.length;
      if (count < minCount || ratio < minScore) continue;
      result.push({
        file,
        partner,
        count,
        commits: withFile.length,
        score: Math.round(ratio * 100) / 100,
      });
    }
  }
  return result.toSorted(
    (a, b) =>
      b.score - a.score ||
      b.count - a.count ||
      compare(a.partner, b.partner) ||
      compare(a.file, b.file),
  );
}

/** Functions with a fan-in or a complexity of ten or more, callers counted only from the file or its importers. */
export function rankHotspots(
  functions: readonly FunctionRow[],
  callers: readonly CallerRow[],
  importers: ReadonlyMap<string, ReadonlySet<string>>,
): Hotspot[] {
  const fanIn = new Map<string, number>();
  for (const { name, file, caller } of callers) {
    if (caller !== file && importers.get(file)?.has(caller) !== true) continue;
    const key = `${file}\0${name}`;
    fanIn.set(key, (fanIn.get(key) ?? 0) + 1);
  }
  return functions
    .map(({ name, file, complexity }) => ({
      name,
      file,
      complexity,
      fanIn: fanIn.get(`${file}\0${name}`) ?? 0,
    }))
    .filter((hotspot) => hotspot.fanIn >= 10 || hotspot.complexity >= 10)
    .toSorted(
      (a, b) =>
        b.fanIn - a.fanIn ||
        b.complexity - a.complexity ||
        compare(a.name, b.name),
    );
}

export function renderSection(
  model: ChangeModel,
  insights: Insights,
  base: string,
): string {
  const out = ['### Architecture', '', summaryLine(model, base), ''];
  if (model.units.length > 0)
    out.push(
      '',
      '| Unit | Status | Files | ± | Blast radius | Tests | Hotspots | Mentions |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...model.units.map((change) =>
        unitRow(change, model, insights.units.get(change.unit.id)),
      ),
    );
  if (insights.coupling.length > 0) {
    out.push('', '**Often changed together, not in this PR:**', '');
    for (const coupling of insights.coupling.slice(0, 10))
      out.push(
        `- \`${coupling.partner}\` with \`${coupling.file}\` (${String(coupling.count)}/${String(coupling.commits)} commits, ${coupling.score.toFixed(2)})`,
      );
  }
  if (model.nonCode.length > 0)
    out.push(
      '',
      `<details><summary>Non-code changes (${String(model.nonCode.length)})</summary>`,
      '',
      ...model.nonCode.map(
        (change) => `- \`${change.path}\` (${change.status})`,
      ),
      '',
      '</details>',
    );
  if (insights.warnings.length > 0)
    out.push('', ...insights.warnings.map((warning) => `> ⚠ ${warning}`));
  return out.join('\n');
}

function unitChange(
  unit: Unit,
  files: readonly FileChange[],
  input: ModelInput,
): UnitChange {
  const status = unitStatus(files);
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const base = { unit, status, files, added, removed };
  if (status === 'deleted') return { ...base, imports: [], newImports: [] };
  const addedTargets = new Set<string>();
  const removedTargets = new Set<string>();
  const targets = new Set<string>();
  for (const file of files) {
    if (unit.owner === 'docs') {
      const content = input.docContents?.get(file.path);
      for (const target of content === undefined
        ? []
        : docRefs(content, input.layout))
        targets.add(target);
      continue;
    }
    for (const path of input.imports.get(file.path) ?? []) {
      const owner = ownerOf(path, input.layout);
      if (owner !== undefined) targets.add(owner);
    }
    const lines = input.importLines.get(file.path);
    if (lines === undefined) continue;
    for (const target of lineTargets(file.path, lines.added, input.layout)) {
      addedTargets.add(target);
      targets.add(target);
    }
    for (const target of lineTargets(file.path, lines.removed, input.layout))
      removedTargets.add(target);
  }
  targets.delete(unit.owner);
  const imports = [...targets].toSorted(compare);
  // Docs references are informational, never a new (red) connection.
  let newImports: string[] = [];
  if (unit.owner !== 'docs')
    newImports =
      status === 'added'
        ? imports
        : imports.filter(
            (target) => addedTargets.has(target) && !removedTargets.has(target),
          );
  return { ...base, imports, newImports };
}

function unitStatus(files: readonly FileChange[]): UnitChange['status'] {
  if (files.every((file) => file.status === 'added')) return 'added';
  return files.every((file) => file.status === 'deleted')
    ? 'deleted'
    : 'modified';
}

function lineTargets(
  file: string,
  lines: readonly string[],
  layout: Layout,
): string[] {
  return lines.flatMap((line) =>
    importSpecifiers(line).flatMap((specifier) => {
      const target = resolveImport(file, specifier, layout);
      return target === undefined ? [] : [target];
    }),
  );
}

function edgeKey(edge: Edge): string {
  return `${edge.from}->${edge.to}`;
}

function summaryLine(model: ChangeModel, base: string): string {
  const hidden = Object.values(model.hidden).reduce((a, b) => a + b, 0);
  const count = model.units.length + hidden;
  if (count === 0 && model.nonCode.length === 0)
    return `No changes vs \`${base}\`.`;
  const labels = model.touched.map((id) => label(model, id));
  const where = labels.length > 0 ? ` in ${labels.join(', ')}` : '';
  return `Changed vs \`${base}\`: ${String(count)} unit(s)${where}`;
}

function unitRow(
  change: UnitChange,
  model: ChangeModel,
  insight: UnitInsight | undefined,
): string {
  const { unit, status, files, added, removed } = change;
  const docs = unit.owner === 'docs';
  const blast = docs ? undefined : insight?.blast;
  const blastText =
    blast === undefined
      ? '–'
      : `${blast.risk} (${String(blast.direct)}/${String(blast.transitive)}, depth ${String(blast.depth)})`;
  const tests = insight?.tests.length ?? 0;
  const untested =
    tests === 0 &&
    status !== 'deleted' &&
    unit.label !== 'tests' &&
    unit.label !== 'config';
  // Docs and CI config have no tests to import them.
  let testsText = String(tests);
  if (docs || unit.id === 'repo__ci') testsText = '–';
  else if (untested) testsText = '⚠ none';
  const hotspots = (docs ? [] : (insight?.hotspots ?? []))
    .slice(0, 3)
    .map(
      (hotspot) =>
        `${sanitize(hotspot.name)} (fan-in ${String(hotspot.fanIn)}, cx ${String(hotspot.complexity)})`,
    );
  const mentions = docs
    ? model.system.nodes
        .filter((node) => change.imports.includes(node.id))
        .map((node) => sanitize(node.label))
    : [];
  return `| ${sanitize(label(model, unit.owner))} / ${sanitize(unit.label)} | ${status} | ${String(files.length)} | +${String(added)} −${String(removed)} | ${blastText} | ${testsText} | ${hotspots.length > 0 ? hotspots.join(', ') : '–'} | ${mentions.length > 0 ? mentions.join(', ') : '–'} |`;
}

function label(model: ChangeModel, id: string): string {
  return model.system.nodes.find((node) => node.id === id)?.label ?? id;
}

/** A table cell: a pipe would split it, brackets could start a link. */
function sanitize(text: string): string {
  return text.replace(/[[\]|]/g, '');
}

export interface ModelInput {
  readonly layout: Layout;
  readonly system: SystemGraph;
  readonly baseSystem: SystemGraph;
  readonly changes: readonly FileChange[];
  /** The repository files each changed code file imports. */
  readonly imports: ReadonlyMap<string, readonly string[]>;
  readonly importLines: ReadonlyMap<string, ImportLines>;
  /** The current text of the changed, non-deleted docs files. */
  readonly docContents?: ReadonlyMap<string, string>;
  readonly maxUnitsPerOwner?: number;
}

export interface ChangeModel {
  readonly system: SystemGraph;
  readonly newSystemEdges: readonly Edge[];
  readonly touched: readonly string[];
  readonly units: readonly UnitChange[];
  /** Per part, the units folded into `+N more`. */
  readonly hidden: Readonly<Record<string, number>>;
  readonly nonCode: readonly FileChange[];
}

export interface UnitChange {
  readonly unit: Unit;
  readonly status: 'added' | 'modified' | 'deleted';
  readonly files: readonly FileChange[];
  readonly added: number;
  readonly removed: number;
  /** Parts this unit imports (docs: mentions). */
  readonly imports: readonly string[];
  /** Imports this change adds. */
  readonly newImports: readonly string[];
}

export interface CouplingOptions {
  readonly minCount?: number;
  readonly minScore?: number;
  readonly maxCommitSize?: number;
}

export interface FunctionRow {
  readonly name: string;
  readonly file: string;
  readonly complexity: number;
}

export interface CallerRow {
  readonly name: string;
  readonly file: string;
  readonly caller: string;
}

export interface Insights {
  readonly units: Map<string, UnitInsight>;
  readonly coupling: Coupling[];
  readonly warnings: string[];
}

export interface Coupling {
  readonly file: string;
  readonly partner: string;
  readonly count: number;
  readonly commits: number;
  readonly score: number;
}

export interface UnitInsight {
  blast?: BlastRadius;
  tests: string[];
  hotspots: Hotspot[];
}

export interface Hotspot {
  readonly name: string;
  readonly file: string;
  readonly fanIn: number;
  readonly complexity: number;
}
