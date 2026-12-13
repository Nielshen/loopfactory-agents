---
type: decision
title: One security rule catalog with three enforcement targets
status: accepted
date: 2026-12-02
---

# 0008. One security rule catalog with three enforcement targets

## Context

A security rule such as "no privileged container" can be enforced where the code is typed, where
it is linted, where the rendered manifests are checked in CI, and where the cluster admits an
object. Written separately in each place, the rules drift apart and nobody can say whether a rule
is enforced everywhere it should be.

## Decision

The security rules are one catalog in TypeScript, one file per rule, holding an id, a rationale, a
severity and allowed and forbidden examples. A rule claims up to three enforcement targets:

1. **A Kyverno policy**, authored in TypeScript and rendered to one committed file. The Kyverno
   CLI runs that file in CI on the rendered manifests, and Kyverno enforces the same file in the
   cluster.
2. **A code rule** (Oxlint or `check`), where the rule has a meaning in source code.
3. **SDK types** that make the unsafe setting unrepresentable, proven by a type test.

`check` verifies that every rule is enforced in each target it claims, that nothing enforces
without a catalog entry, and that the examples pass and fail as stated in every claimed target.

It is a catalog, not a shared DSL: each target keeps its own implementation beside the rule.

## Reasons

- Only the policy is a boundary against an untrusted party; types and lint help the honest author
  early. Naming the three as targets of one rule keeps that difference visible.
- One policy file with two enforcement points means CI checks exactly what the cluster enforces.
- Shared examples prove one bad intent stopped at every claimed target, and they are the test
  that a rule is added red first.
- A linter reads a syntax tree and a policy reads a JSON object. A DSL compiled to both could
  express only their small overlap, few rules have both meanings, and a compiler bug would be a
  silent gap in every rule. In a catalog a gap is one rule, and its example shows it.

## Consequences

- The expression inside a policy stays a string that TypeScript cannot type; only the examples
  test it.
- An admission webhook sits in the path of every write. Policies start by reporting and deny only
  after a clean background report; a spike decides whether the API server enforces the simple
  validations itself.
- The existing workflow and secret rules of `check` get catalog entries with a code target only,
  so the catalog is wider than Kubernetes.
- Kyverno's API and Oxlint's plugin API both still move; each change touches the affected rules,
  not a compiler.

Details: [plan, section 17](../plan/security-rules.md).
