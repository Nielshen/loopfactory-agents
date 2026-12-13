---
type: plan
title: "Step 2a: check, shared configs, the docs rule"
---

# Step 2a: `check`, shared configs, the docs rule

- **Builds:** the lint spike (below); `config/{oxlint,oxfmt,remark,knip}`,
  `config/tsconfig.base.json`; `bin/loopfactory`;
  `src/check/{branch,secrets,private,frozen,workflows,docs,knip,pr-title}.ts`; `src/remark-okf/`;
  `.gitleaks.toml`; the pre-commit secret scan; `CONTRIBUTING.md`, `SECURITY.md`;
  `.editorconfig` and an example editor settings file.
- **Spike, recorded in a doc under `docs/`:** Oxlint's wall time and differing findings against
  the old linter on the first two apps; whether each own rule runs through the JS-plugin API;
  whether oxfmt can express the wanted import grouping (decides `import-groups`); oxfmt's diff
  against the old formatter; knip under Bun and its run time; whether Oxlint's `unicorn/no-null`
  has the original rule's exceptions; whether Oxlint now ships a native equivalent of
  `normalized-import-paths`.
- **Done when:** the harness lints and formats itself with its own exported configs and no
  baseline; a home path, a fake key, `pull_request_target`, an unpinned action, a doc without
  `type`, a dead relative link, a docs directory without a complete `index.md`, an unused export
  or a PR title that is not a Conventional Commit turns `check` red locally and in CI.
- **Test:** `bun test`, with a passing and a failing fixture per rule (incl. a doc with no
  frontmatter at all).
- **Eval cases:** none, code only.
- **Reads:** [section 3](../layout.md), [section 4](../coding-standards.md), [section 13](../open-source.md), [section 14](../security.md).

Up: [build plan](index.md).
