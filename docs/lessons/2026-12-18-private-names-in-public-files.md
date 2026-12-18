---
type: Lesson
date: 2026-12-18
kind: secret
scope: generic
enforced_by:
  - src/check/private.ts#LOOPFACTORY_PRIVATE_NAMES
---

# A private detail in a public repository stays in its history

A file shared by parallel agents carried private details into a public repository, and removing
them later did not remove them from the history. The `private` rule refuses home-directory
paths, e-mail and IP addresses and the names of the private names list in every committed file,
before they land. Pull request text is not scanned by it.
