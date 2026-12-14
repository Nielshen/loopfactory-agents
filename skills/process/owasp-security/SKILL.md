---
name: owasp-security
description: Use for a security review, audit or threat model (OWASP, ASVS), and when adding, rotating or debugging a secret.
---

# OWASP security review

Review against OWASP ASVS 5.0.0 (https://github.com/OWASP/ASVS/tree/v5.0.0), the requirement
standard, not against a checklist from memory.

1. Read the code that handles input, identity, files, queries, secrets and output.
2. For each finding give: `file:line`, what an attacker can do, the ASVS 5.0.0 chapter and
   requirement ID it breaks (`V<chapter>.<section>.<requirement>`), and a severity (critical,
   high, medium, low).
3. Fetch the requirement text when a documentation or web tool is available; an ID quoted from
   memory without that check is marked "unverified".
4. For each kind of finding that a tool can catch, name the check that would hold it (a SAST
   rule, a dependency scanner, a lint rule) instead of only the fix.

Never invent a requirement ID; if none fits, say so.

## Secrets: the broker way

A secret value in the session reaches the model provider, so never bring one in.

- Name a secret by its path. Create, rotate, grant and revoke it through the secret broker, with a
  value the broker or a generator makes, never one typed into a command.
- Read only metadata: version, age, consumers. Never the value (`get`, `cat .env`, `printenv`, a
  decoded Kubernetes Secret).
- Debug through telemetry and logs, or the broker's redacting `run`.
- Prefer no secret (workload identity) or a short-lived credential for this agent and task.
- Never ask a person to paste a value into the chat; point them to the console form or a local
  setup script that writes it straight into the secrets store.
