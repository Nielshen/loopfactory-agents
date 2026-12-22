---
type: spike
title: Lint tools spike (build step 2a)
status: partly done; timing and the old-tool comparison are open
date: 2026-12-02
---

# Lint tools spike (build step 2a)

The spike that [plan step 2a](../plan/build/step-02a-check.md)
asks for. Versions: `oxlint` 1.96.0 with `oxlint-tsgolint` 7.0.2009, `oxfmt` 0.81.0, `knip`
6.50.0, Bun 1.4. Run on 2026-12-02 while another session ran timing-sensitive work on the same
machine, so **no wall time was measured** anywhere.

## Results

| Question | Result | Evidence |
|---|---|---|
| Oxlint's wall time against the old linter | **Open.** Not measured: the machine was shared with timing-sensitive work | none |
| Oxlint's differing findings on the first two apps | **Partly.** One read-only run of the base config, without the type-aware rules, on the first app: several thousand findings, most of them in generated or vendored directories the old linter excludes. Largest groups: `explicit-member-accessibility` (a written `public`), `no-explicit-any`, `unicorn/no-null`, `sort-imports`, `consistent-type-imports`, `consistent-type-assertions`, `max-lines`, `import/no-cycle`. Many of the old linter's disable comments are unused under Oxlint. The second app and a rule-by-rule comparison with the old linter's own output are open | One run, output not kept |
| Does each own rule run through the JS-plugin API | **Yes, all of them** (step 2b). Oxlint 1.96 runs ESLint selectors as visitor keys (so `restricted-syntax` needs no own selector engine), validates rule options against the rule's JSON schema and rejects unknown keys, applies fix arrays, and offers scope analysis (`getDeclaredVariables` with resolved references), which `step-down-functions` uses. The ESLint fallback is not needed | `src/lint-rules/*.test.ts` through the real binary |
| Can oxfmt express the import grouping of spec 3.3 | **Yes.** `sortImports.groups` (built-ins, external, parent, sibling, index, others, internal), `internalPattern` filled with the top-level directories of the source root, `newlinesBetween: false`. Side-effect imports are not moved. One difference: inside a group oxfmt compares case-insensitively as text, not segment by segment. `import-groups` is not built | `config/oxfmt.test.ts` |
| oxfmt's diff against the old formatter | **Open** for the two apps (no run against other repos). On this repo: short JSON arrays are joined onto one line and YAML strings get single quotes. oxfmt also pads Markdown tables to aligned columns, so `@nielshen/loopfactory/oxfmt` leaves `*.md` to the docs linter | This repo's first format |
| knip under Bun and its run time | **Runs** through its `knip-bun` binary and finds unused exports and files here. Run time not measured | `src/check/knip.test.ts` |
| `unicorn/no-null` exceptions | `Object.create(null)` and `x === null` are not reported, as in the original rule; a `checkStrictEquality` option exists. The React `useRef(null)` and DOM `insertBefore(x, null)` exceptions were not probed | A probe file, not kept |
| A native equivalent of `normalized-import-paths` | **No.** Oxlint 1.96's import plugin has no `no-useless-path-segments`; step 2b builds the own rule | `oxlint --rules` |

## Found on the way

- **The test rules do not see `bun:test`.** Oxlint's jest rules (focused, disabled, no `expect`)
  report a file that imports from `vitest`, but nothing in one that imports from `bun:test`, and
  the jest settings have no option for the import source. Bun itself fails a run that holds
  `test.only` when `CI=true`, so `check` runs the tests with `CI=true` and a focused test turns it
  red locally and in CI. Since step 2b the `tests` preset also reports `skip`, `only`, `todo`,
  `if`, `skipIf` and `todoIf` on `test`, `it` and `describe` anywhere in the callee chain
  (`test.skip.each`, `test.each(…).skip`, `test['skip']`), and the runners `xit`, `xtest`,
  `xdescribe`, `fit` and `fdescribe`, through `loopfactory/restricted-syntax` selectors (spec
  2.8), with no extra own rule.
- **`declared-dependencies` is dropped** (spec 3.11, step 2b). knip reports a package that a
  workspace imports without declaring it, also when a sibling workspace declares it
  (`src/check/fixtures/knip/unlisted`). It is stricter than the spec on one point: a type-only
  import of an undeclared package is reported too. The spec's `production` option (no
  development-only package in product files) is not wired; knip's production mode would cover it.
- **Oxlint and oxfmt run under Bun.** Both packages ship Node entry scripts; `check` starts them
  with Bun, so CI needs no Node version for the TypeScript configs.
- **remark under Bun.** remark, `unified-engine` and `remark-validate-links` run under Bun.
  `remark-validate-links` also checks links to files outside the linted set, headings included
  (only when the engine loads it itself; `check` did not, and the own rule `okf-link` replaced both).
  Whether an editor extension loads the local plugin is open.
- **Strict typing of the remark preset.** With `exactOptionalPropertyTypes`, a typed plugin list
  rejects remark's own plugins, so `@nielshen/loopfactory/remark` exports a processor factory instead of a
  preset object.

## Open

- Oxlint wall time against the old linter, and knip's run time: on a quiet machine.
- The first app with the type-aware rules on; the second app at all; a rule-by-rule diff with the
  old linter's output.
- oxfmt against the old formatter on both apps.

Up: [spikes](index.md).
