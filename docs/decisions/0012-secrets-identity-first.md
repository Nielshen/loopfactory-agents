---
type: decision
title: Secrets are identity first and rotated automatically
status: accepted
date: 2026-12-16
---

# 0012. Secrets are identity first and rotated automatically

## Context

Every long-lived credential is a value someone can copy, leak or forget to rotate. Agents make
both risks larger: they add a credential because it is the quickest way to make a call work, and
while debugging they print what a command reads, a secrets file or a request with its header
included, into a transcript that is kept and logged. Rotation by hand depends on someone
remembering it, and "rotated" is often only claimed.

## Decision

The owner decided on 2026-12-16 that the harness states one rule for secrets:

1. Prefer no secret. Workloads, pipelines and agents authenticate with their identity (OIDC,
   workload identity federation, keyless signing) wherever the other side supports it.
2. Where a secret must exist, it is generated inside the secret store and rotated automatically.
   No person or agent sees its value.
3. Manual rotation is an exception, entered in the secret register with the reason, an owner, an
   interval and a date on which the exception is challenged again. A registered exception creates
   a task for its owner before it is due; the task closes when the rotation has been observed,
   not when someone says so.
4. A secret that is not in the register fails the check, and so does a manual entry without an
   exception record.
5. Before a secret is added, the vendor's current documentation is checked for an identity or
   rotation mechanism and cited in the change. No long-lived credential is added because it is
   quicker.
6. No value is printed, copied or committed. A secret is referred to by its name or path only.

The skill `secrets` carries the rule into sessions, together with the one habit the model lacked
unaided: a diff or dump that may hold a credential is filtered and masked before it is shown.

## Reasons

- A credential that does not exist cannot leak; an identity token lives for minutes.
- A value nobody sees cannot be pasted, logged or committed, and a store that rotates it does not
  depend on anyone remembering.
- An exception that is registered with an owner and a challenge date stays visible and is
  questioned again, instead of becoming the default.
- Observed rotation is evidence; a closed task on someone's word is not.

## Consequences

- The secret register, its `check` rule and the owner task are not built yet; until then points
  3 and 4 are written rules ([plan, section 14.2](../plan/security.md#142-secrets-identity-first-then-automatic-rotation)).
- Adding a credential takes longer: a documentation check and a citation first.
- Where a vendor offers neither identity nor rotation, the credential is a registered exception,
  not a quiet default.

Details: [plan, section 14.2](../plan/security.md#142-secrets-identity-first-then-automatic-rotation).
