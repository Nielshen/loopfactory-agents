---
name: setup
description: Use when the user asks to set up loopfactory in a product repo, after new-app made one, after a harness bump, or in a fresh clone. Safe to run again.
---

# Setup

Fits a product repo to the harness: the pieces that are not inherited and not generated. Run it
from the repo root. There is no `setup` command; this skill is the procedure. A run on a repo
that is already set up changes no tracked file.

1. **Read first.** `harness.config.ts`, `package.json`, `AGENTS.md`, `docs/index.md` and, if it
   exists, `docs/agents/harness.md`. If the `product` block (`summary`, `domain`, `dataBoundary`,
   `owner`) is missing, ask the owner for it in one message and stop until the answer.
2. **Pre-commit hook.** Hooks are not tracked, so every clone needs this step.
   `.git/hooks/pre-commit`, executable, with exactly:

   ```sh
   #!/bin/sh
   # loopfactory: the staged-secrets scan
   exec bunx loopfactory check --staged-secrets
   ```

   A hook with other content stays; report it instead of overwriting it. The sandbox refuses
   writes under `.git/hooks`: then do not work around it, but end the answer with the one
   command for the owner to run:

   ```sh
   printf '#!/bin/sh\n# loopfactory: the staged-secrets scan\nexec bunx loopfactory check --staged-secrets\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
   ```
3. **Harness facts.** `docs/agents/harness.md` (frontmatter `type: reference`) states what the
   harness's skills need to know about this repo, each read from the files, never guessed: the
   check, fix and test commands from `package.json` scripts; the base branch; each project with
   its path and shape from `harness.config.ts`; where specs, acceptance suites and decisions
   live. `docs/agents/index.md` lists it, `docs/index.md` lists `agents/`, and `AGENTS.md` has
   one pointer line to it under `## Pointers`. `AGENTS.md` stays under 100 lines.
4. **Generated files.** `bunx loopfactory stubs --write`.
5. **Compiler flags**, only in a repo that had code before the harness: switch a stricter
   TypeScript flag of the base on only where `tsc --noEmit` stays green; list the others in the
   answer, one follow-up PR each.
6. **Check.** `bun run check` exits 0. If it fails on something this skill wrote, fix it; report
   the rest.

## Running again

- Compare before you write. A file that already states the right facts stays as it is, byte for
  byte, whatever its wording; change only a fact that is wrong or missing.
- Write no dates, run times or other stamps, so a second run has nothing to update.
- Setup does not commit. The answer lists every file it changed, or says that nothing changed.
