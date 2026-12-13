---
name: owasp-security
description: Use when asked for a security review, audit or threat model, or to check code against OWASP, ASVS or secure-coding requirements.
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
