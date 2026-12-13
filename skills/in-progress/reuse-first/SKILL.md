---
name: reuse-first
description: Use before adding a dependency, framework, tool or new capability, also when the user suggests a library.
---

# Reuse first

Before adding a dependency, a framework or a tool, go through these steps in order and stop at the
first that solves the problem. A library the user suggests goes through them too; if the repo
already has what is needed, use that and say why.

1. Search the repo for a helper, tool or skill that already does it (`rg` for the behaviour, not
   only for a library name), and the runtime's built-ins.
2. Compose it from what exists.
3. A proven open-source package with a permissive license. Check the license from the registry
   (`npm view <pkg> license`), record the SPDX ID, and flag GPL, AGPL, SSPL, BUSL or
   non-commercial terms.
4. Only then add it, pinned to an exact version, with the reason 1 to 3 failed and its license
   in the PR.

## Against feature creep

- No abstraction, parameter or hook "just in case"; extract a shared helper on the third copy.
- Name the concrete problem before building a capability; the simplest thing that works, then
  stop.
- Spend new or risky technology only where it is the product's actual difference.
