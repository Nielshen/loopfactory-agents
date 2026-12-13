---
type: plan
title: "Step 2c: the sandbox for foreign code"
---

# Step 2c: the sandbox for foreign code

- **Builds:** `src/review-external.ts` (`loopfactory review-external <n>`, [section 14](../security.md)): a sandbox
  without credentials on macOS and Linux; dependencies are fetched with install scripts off, then
  the network is cut; no access outside a temp folder.
- **Done when:** `review-external` runs a fork's tests with no token and no network.
- **Test:** a fixture fork that tries to read a token and to reach the network.
- **Eval cases:** none, code only.
- **Why its own step:** split from [step 2a](step-02a-check.md), because a sandbox for two platforms is not small.
- **Settled:** Apple's `container` on macOS, `docker` or `podman` on Linux, one throwaway
  container per run from a digest-pinned Bun image ([spike](../../spikes/review-external-sandbox.md),
  [ADR 0009](../../decisions/0009-vm-sandbox-for-foreign-code.md)).
- **Reviewing agent:** a separate Claude Code process through the Agent SDK of the eval runner,
  isolated like a live eval run (no settings, no token in its environment, no session kept, `Read`,
  `Grep` and `Glob` only inside the temp folder, `Write` only into its own folder, no `Bash`;
  enforced by the tool list, a `PreToolUse` hook and `dontAsk`, as Claude Code's OS sandbox wraps
  only `Bash`). Its only output is the review file; the
  trusted outer session posts it when the maintainer asks. Tests use a stub; one live smoke run on
  the fixture fork is recorded in the [spike](../../spikes/review-external-sandbox.md).
- **Reads:** [section 14](../security.md).

Up: [build plan](index.md).
