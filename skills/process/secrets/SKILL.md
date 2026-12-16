---
name: secrets
description: Use when a task adds, uses, rotates or debugs a secret, token, key or other credential.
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
5. Before adding a secret, check the vendor's current documentation for an identity or rotation
   mechanism and cite it in the change. Never add a long-lived credential because it is quicker.
6. Never print, copy or commit a value. Refer to secrets by path only.

## Never show a value

A value that reaches a command's output or a file you read is in the transcript and the logs:
treat it as exposed.

- Debug by name, never by value: list names (`cut -d= -f1 .env`, `env | cut -d= -f1`), test
  presence and length (`[ -n "$X" ]`, `${#X}`), compare hashes. Never read or `cat` a secrets
  file whole; no `printenv`, `env` or `set` dump; no `bash -x` or `set -x` over a line that
  expands one.
- No verbose HTTP while a credential is in a header or the URL: no `curl -v` or `--trace`, no
  printed effective URL. Never put a credential in a URL.
- A config diff or dump that may carry tokens (rendered manifests, a secret object, a state
  file) is filtered to the changed paths, with values masked.
- Pass a credential on stdin or in a file of mode 600 (`--password-stdin`, `curl -H @file`),
  never as a command-line argument.
- Scratch files go in a subdirectory of your own per agent and task, mode 700, never a shared
  generic name such as `/tmp/token`; remove them when done.
- If a value was exposed anyway (in output, a file, a commit or a log), say so at once in your
  next message, name where it showed and propose rotating it.
