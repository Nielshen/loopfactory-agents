---
type: plan
title: "Coding standards"
---

# 4. Coding standards

Standards reach every repo as configuration that a tool enforces, not as prose in `AGENTS.md`. The
harness exports the configs; a product extends each in a few lines and adds only its own rules.
The full rule list and the behaviour of every own rule are in
[specs/lint-rules.md](../specs/lint-rules.md); the tool decision is
[ADR 0003](../decisions/0003-oxlint-oxfmt-knip.md).

## 4.1 Tools

| Job | Tool | Replaces |
|---|---|---|
| Lint, incl. type-aware rules | Oxlint with `oxlint-tsgolint` (runs on TypeScript 7) | ESLint, typescript-eslint and their plugins |
| Own rules | One Oxlint JS plugin in `src/lint-rules/` (ESLint v9-style rule API, alpha in Oxlint) | Custom ESLint rules and selector rules |
| Format, import order, `package.json` order | oxfmt | Prettier and its plugins, an import-order lint rule |
| Unused files, exports and dependencies | knip, as a rule in `check` | nothing (new) |
| Commit convention | The PR-title rule in `check` (squash merges put only the PR title on `main`) | commitlint and the commit-msg hook |
| Compiler | TypeScript 7 only | A second TypeScript 6 install kept for the old linter's parser |
| Docs | remark ([section 3](layout.md)) | nothing (new) |

State of the tools on 2026-12-02: `oxlint` 1.96.0 with type-aware linting stable since 2026-07
(61 of 63 targeted typescript-eslint type-aware rules), `oxfmt` 0.81.0, both MIT. oxfmt is 0.x, so
its output may change between releases: it is pinned, and a bump is one reformat commit.

**Import order** is the formatter's job if oxfmt can express the wanted grouping (built-ins,
external packages, relative, project-internal last; no blank lines between imports). The step 2
spike decides. If it cannot, the own rule `import-groups` from the spec is built instead and
oxfmt's import sorting is switched off.

**ESLint as a named fallback.** Four own rules need the alpha JS-plugin API. If the spike shows
that one of them does not run there, that rule alone runs under ESLint after Oxlint, without type
information, and a repo that uses the fallback says so in `harness.config.ts`. No rule that needs
type information is planned as an own rule.

## 4.2 The exports

| Export | Content |
|---|---|
| `@nielshen/loopfactory/oxlint` | The `correctness` category as errors; the type-aware strict set **on from the start** (the `no-unsafe-*` family, `no-explicit-any`, `no-deprecated`, `no-unnecessary-condition`, the promise rules); module hygiene (ESM, named exports, top-level `import type`); TypeScript consistency (`interface` over `type`, one array syntax, no namespaces); `unicorn/no-null`; `max-lines` 800; the own rules of the spec, among them step-down for functions and types, `ban-switch` and `ban-enum`; helpers `base`, `layers`, `zone`, `restrict` and `loosen`; opt-in presets `react` and `tests` |
| `@nielshen/loopfactory/tsconfig.base.json` | `strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, `moduleDetection: force`, `forceConsistentCasingInFileNames`, `resolveJsonModule`, `moduleResolution: bundler`, `noEmit` |
| `@nielshen/loopfactory/oxfmt` | LF, 2 spaces, width 80, single quotes, sorted imports, sorted `package.json`, one shared ignore list for build output, caches, coverage and report files |
| `@nielshen/loopfactory/remark` | The docs linter of [section 3](layout.md) |
| `@nielshen/loopfactory/knip` | Entry points taken from `harness.config.ts` |

The harness pins every tool as its own dependency, so a product pins one thing, the harness tag,
and Renovate bumps the tools in the harness repo. A product's whole lint file:

```ts
// oxlint.config.ts
import { base, layers, loosen } from '@nielshen/loopfactory/oxlint';

export default base({
  importStyle: 'absolute',
  layers: layers({ ui: ['engine'], engine: ['ui'], shared: ['ui', 'engine'] }),
  loosened: [
    loosen('unicorn/no-null', 'off', {
      files: ['src/wire/**'],
      reason: 'the JSON wire format carries null',
    }),
  ],
});
```

Every rule runs at `error`. There is no `warn` level, and CI runs with zero warnings allowed.

**`ban-switch` is on.** A lookup object typed with `satisfies Record<Union, …>` keeps the
compiler's check for a missing case, so exhaustiveness is not lost.

**`unicorn/no-null` is on.** Where data really carries `null` (JSON on the wire, a database row, a
DOM result), the product loosens the rule for those files with a reason.

**Step-down is on for functions and for types.** A file reads from the general to the detailed:
callers stand above the functions they call, and a type stands below the last statement that uses
it. No maintained public rule does this (the known ones enforce the opposite order), so both are
own rules. A separate fixer moves declarations in existing files and proves that nothing but
movement happened (spec, section 4).

**What no linter can check** (a name that says what a thing is for, whether a function does one
thing, whether an abstraction earns its place) stays in the `code-review` skill and nowhere else.

## 4.3 New repo, existing repo

**New repo.** `new-app` writes the short config files and the pin, so a repo is strict from its
first commit, with no baseline file.

**Existing repo: a baseline that may only shrink.** Oxlint has no bulk-suppression file, so the
ratchet lives in `check`: `loopfactory check --baseline` runs Oxlint with JSON output and writes
`lint-baseline.json`, a count per file and rule. knip's findings go into the same file.

| Case | `check` |
|---|---|
| A file has more violations of a rule than recorded | Red, and all of them are shown |
| A file has fewer than recorded | Red until `check --baseline --prune` is run, so the baseline shrinks in the same PR |
| A count rises or an entry is added | Red, unless the PR also moves the harness tag |

The strict type rules are on in the base from the first release; an existing repo records its
current violations in the baseline instead of switching the rules off. TypeScript has no baseline:
`setup` switches a compiler flag on only where it produces no error and lists the others as one
follow-up PR each.

**A rule change** ships in a new harness tag. The product's bump PR is the one place where the
baseline may grow: it fixes the new violations or records them, and the reviewer sees the added
counts in the diff.

**Checked against the existing products.** Before a harness release, every changed shared rule or
config runs read-only against each existing product: `loopfactory check --against <path>` reports
new findings per rule and the run time. The release notes carry that table, so a bump PR knows its
work before it starts.

## 4.4 Inherited, not dictated

The harness base is the minimum every repo gets.

| A product may | How | Seen by |
|---|---|---|
| Add rules | Its own entries after the base | The normal diff |
| Tighten a base rule | The same | The normal diff |
| Loosen a base rule (off, weaker options, fewer files) | Only through `loosen(rule, setting, { files, reason })` | `check` prints every loosening with its reason on each run and in the PR's check summary |
| Skip paths (`ignore`) | The same: `loosen('ignorePatterns', 'off', { files, reason })` names each pattern | The same |

`check` computes the effective config per file group and compares it with the base. A base rule
that is weaker than in the base without a `loosen()` line is red; a `web()` config is compared with
`web()`. A rule goes by one name: `check` also reads what `oxlint --print-config` makes of the file,
and a difference is red. The same holds for `tsconfig.json`: a base flag set back needs an entry under `loosened` in `harness.config.ts`.

Oxlint overrides replace a rule's options instead of merging them. So the `restrict` and `zone`
helpers always emit the base restrictions again, and a config test (spec, section 3.13) proves for
every workspace config that a forbidden import is still reported.

Up: [plan](index.md).
