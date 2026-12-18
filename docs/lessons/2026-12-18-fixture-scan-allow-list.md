---
type: Lesson
date: 2026-12-18
kind: secret
scope: generic
enforced_by:
  - src/check/public-fixtures.ts
  - src/check/public-fixtures.test.ts#each name or address outside the reserved ones fails
---

# A deny-list of host names misses what it does not list

A fixture scan that refused a fixed list of top-level domains let internal-looking names through
(`.internal`, `.svc`, `.local`, an unlisted generic domain, IPv6). Only an allow-list of the
names and ranges reserved for documentation is complete.

The `private` rule now holds the fixtures of a public repository (`publicFixtures` in
`harness.config.ts`) to that allow-list: host names only from the reserved documentation names,
addresses only from the documentation ranges, loopback included.
