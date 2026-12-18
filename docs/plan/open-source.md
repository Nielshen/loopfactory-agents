---
type: plan
title: "Open source"
---

# 13. Open source

- **Private first.** The repo is private until v0.1.0 exists and a scrub review of the whole tree
  and history has passed. Then it becomes public.
- **License and repo** (owner decision 2026-12-13). Apache 2.0, copyright Niels Hensler, with a
  `NOTICE` file. The public repo is the successor `Nielshen/loopfactory-agents`, started with one
  fresh commit; its landing page (`site/`) is served by GitHub Pages. The eval records of the old
  history moved over with `loopfactory release reanchor <old-clone> --write`, which moves a record
  to the new HEAD only when its case, text and runner inputs are byte-identical; the others ran
  again.
- **Private-content check.** Part of `check`, locally and in CI: gitleaks at a pinned version for
  secrets, plus a pattern check for home-directory paths, e-mail addresses and IP addresses. Names
  that are themselves private (private repos, people, accounts) are not listed in the repo: the
  local run reads them from a file outside it, CI from a repository secret. Eval fixtures,
  `history.jsonl` and usage numbers pass the same check. A legitimate match (a public support
  address, a documented IP) goes into `private-allowlist.json`: entries of `path` (a file or a
  glob, so one entry covers a generated tree), `pattern` (the found text as a masked literal, every
  `.` and `/` escaped, no wildcard) and `reason`. RFC 1918, link-local and CGNAT addresses are an
  address plan, not private data: `private.allowInternalRanges` in `harness.config.ts` lets them
  pass, on by default for `dataBoundary: 'internal'`; a public IP never passes. An entry
  without a reason, with a broader pattern or that allows nothing is red; the file itself is
  scanned like any other. It never allows a private name, and gitleaks has no such list.
  In a repo whose data boundary is public, the files of `publicFixtures` (by default the
  directories `fixtures`, `testdata`, `__fixtures__`, `__snapshots__`, `__mocks__`, `cassettes`,
  `recordings` and `__recordings__`, and `*.har` files) are held to an allow-list: host names
  only under `example.com`, `example.org`, `example.net`, `.example`, `.test`, `.invalid` or
  `localhost`, IPv4 only from the documentation ranges and loopback, IPv6 only from
  `2001:db8::/32` and `::1`. How the scan tells a host from a file name or a version is written in
  `src/check/public-fixtures.ts`; an exception is an entry of the same allowlist, with a reason of
  three words or more. The scan catches a real host written down carelessly; deliberate
  obfuscation is the reviewer's job.
- **Scrub rule.** A skill, tool or rule extracted from a private repo keeps the technique and
  loses the source: names, paths, numbers and data become generic examples. The history starts
  fresh; nothing is imported with its commits. The reviewer checks this on every extraction PR.
- **Clean-room rule for lint rules.** Rule ideas may come from anywhere; code, config, messages
  and names do not. Rules are implemented from [specs/lint-rules.md](../specs/lint-rules.md) alone.
- **Repo docs.** `README.md` with a three-command quickstart (add marketplace, install,
  `/loopfactory:setup`); `CONTRIBUTING.md` (a change to a skill or agent brings its eval case with
  a red and a green record, or the maintainer records them; agent-written PRs say so);
  `SECURITY.md` (private reports through GitHub security advisories; a plugin runs with the
  user's rights).
- **Releases.** A git tag `vX.Y.Z`, signed by the owner; CI checks that `plugin.json` carries
  the same version and that the full suite is recorded green for the tagged tree, then publishes
  the tree's SHA-256 (with an attestation once the repo is public) and the package
  `@nielshen/loopfactory` to GitHub Packages ([step 14](build/step-14-domain-skills.md),
  [install guide](../guides/install.md)). Products pin the release, so nothing changes under a
  running product.

Up: [plan](index.md).
