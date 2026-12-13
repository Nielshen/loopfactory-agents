---
type: plan
title: "Step 4: usage counting"
---

# Step 4: usage counting

- **Builds:** `src/usage.ts`, the counts file outside the repo.
- **Done when:** `usage` prints skill, agent, command, MCP and CLI-verb counts for 30 days of real
  sessions, with no transcript text.
- **Test:** `bun test` on recorded, scrubbed transcript lines.
- **Eval cases:** none. Built early so that 30 days of numbers exist by [step 12](step-12-metrics-selfcheck.md).
- **Reads:** [section 10](../self-improvement.md).

Up: [build plan](index.md).
