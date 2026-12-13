---
type: plan
title: "Step 14: signed v0.1.0 (domain skills deferred)"
---

# Step 14: signed v0.1.0 (domain skills deferred)

**Domain skills are deferred** (owner decision, 2026-12-11): no new skill without a real failure.
The skills of [section 12](../domain-skills.md) are written later, each from a lesson that failed in
a real session and its case that goes red without the skill. v0.1.0 ships the process skills and
agents of steps 5 and 6 as they are.

- **Builds:** `.github/workflows/release.yml` (reusable through `workflow_call`, and run by the
  harness itself on a pushed `v*` tag) and `loopfactory release` (`src/release.ts`):
  - `release prepare <version>` changes the `version` of `.claude-plugin/plugin.json` and
    `package.json` and nothing else, runs `check`, runs locally the gating cases without a valid
    record (`loopfactory eval green <case…>`: 3 runs, the pinned model, on the owner's login; no
    budget limit; every case the first time), and prints the commit and
    the exact `git tag -s` command. It never creates, signs or pushes a tag: that is the owner's
    alone.
  - The workflow's gates: GitHub verified the tag's signature (an unsigned or lightweight tag
    fails); the version of the manifest and of `package.json` equals the tag; `check` is green;
    and every case has a valid green record on the pinned model. A record stays valid per case
    while that case's inputs are unchanged (owner decision 2026-12-13, the idea of `prompt-tdd`):
    its case folder and its targets' text (hashes), the eval library and runner (`evals/lib/`,
    the runner's manifest and lockfile, `src/eval.ts`, `src/eval/`), and `bin/` and `src/` for a
    case that runs the CLI. A change elsewhere reruns only the cases it touches.
    A case whose targets all live in `skills/in-progress` is run and recorded but does not gate
    (owner decision 2026-12-12): what it guards is not shipped. CI never runs the suite; without the
    committed records the release fails.
  - Its assets: `plugin-tree.sha256` (the SHA-256 of every file of the tag, `sha256sum` format;
    its own digest is in the notes), an artifact attestation of it
    (`actions/attest-build-provenance`; skipped with a notice while the repo is private, since
    GitHub offers none to a private repo of a personal account), and notes listing the changes to
    `bin/`, `src/`, `hooks/` and the workflows since the previous tag.
  - The package (owner decision 2026-12-12): in the harness repo alone, the `publish` job puts
    `@nielshen/loopfactory` at the tag's version on GitHub Packages (`bun publish`;
    `package.json` `files` and `publishConfig`). Products install it with their own
    `GITHUB_TOKEN` ([install guide](../../guides/install.md)).
  - Each job holds only the permission it uses: the attestation job `id-token` and
    `attestations`, the release job `contents: write`, the publish job alone `packages: write`.
- **Done when:** the full suite is green on the pinned model and recorded; one run without the
  plugin is recorded and its removal list handled (not gated by the workflow); the tag is signed
  by the owner, and the workflow published the checksum, the package and, once public, the
  attestation.
- **Test:** `release` unit tests on fixture repos and fixture API answers (no real tag, no real
  release); the full suite before the tag.
- **Eval cases:** none new.
- **Reads:** [section 9](../evals.md), [section 13](../open-source.md),
  [section 14](../security.md).

Release order for the owner:

1. On a release branch: `bun run loopfactory release prepare 0.1.0`.
2. Commit `.claude-plugin/plugin.json`, `package.json` and `evals/history.jsonl`, open the PR,
   merge it.
3. On the merged commit: `git tag -s v0.1.0 -m "loopfactory v0.1.0" origin/main`, then
   `git push origin v0.1.0`. While the repo is private the release has no attestation.
4. Once the package exists: the owner's two settings of the
   [install guide](../../guides/install.md) (Actions access to the package, access to the
   reusable workflows).

Up: [build plan](index.md).
