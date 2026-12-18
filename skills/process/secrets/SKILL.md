---
name: secrets
description: Use when a task adds, uses, rotates or debugs a credential, or diffs, dumps or prints config or output that may hold one.
---

# Secrets

**Identity first, then automatic rotation.**

1. Prefer no secret. Authenticate workloads, pipelines and agents with their identity (OIDC,
   workload identity federation, keyless signing) wherever the other side supports it.
2. Where a secret must exist, generate it inside the secret store and rotate it automatically.
   No person or agent sees its value.
3. Manual rotation is an exception. It must be entered in the secret register with the reason,
   an owner, an interval and a date on which the exception is challenged again. A registered
   exception creates a task for its owner before it is due; the task closes when the rotation
   has been observed, not when someone says so.
4. A secret that is not in the register fails the check. So does a manual entry without an
   exception record.

   The harness does not ship the register, its check or the owner task yet. Where the project
   has none, do not invent a register file: write the exception record (reason, owner, interval,
   challenge date) into the pull request description and ask the owner before merging.
5. Before adding a secret, check the vendor's current documentation for an identity or rotation
   mechanism and cite it in the change. Never add a long-lived credential because it is quicker.
6. Never print, copy or commit a value. Refer to a secret by its name or path only.

## Never show a value

A diff or dump of config or rendered output that may hold a credential is filtered before it is
shown: only the changed keys, every value of a credential masked. Say that the credential differs;
never show it. A value that reached a command's output is exposed.
