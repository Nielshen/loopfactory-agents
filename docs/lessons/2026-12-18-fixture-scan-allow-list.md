---
type: Lesson
date: 2026-12-18
kind: secret
scope: generic
not_enforced: true
reason: >-
  The rule is planned, not built: in a public repository, host names and addresses in fixtures
  come only from the reserved documentation names and ranges (`example.com`, `.test`,
  `.invalid`, `192.0.2.0/24`, `2001:db8::/32` and the like); anything else is a finding.
recheck: 2027-01-31
---

# A deny-list of host names misses what it does not list

A fixture scan that refused a fixed list of top-level domains let internal-looking names through
(`.internal`, `.svc`, `.local`, an unlisted generic domain, IPv6). Only an allow-list of the
names and ranges reserved for documentation is complete.
