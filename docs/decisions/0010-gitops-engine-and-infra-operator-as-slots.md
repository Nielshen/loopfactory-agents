---
type: decision
title: The GitOps engine and the infra operator are platform slots
status: accepted
date: 2026-12-13
---

# 0010. The GitOps engine and the infra operator are platform slots

## Context

[0007](0007-platform-tooling.md) prescribed Argo CD as the GitOps engine and Crossplane, through
Managed Resources only, for resources outside the cluster. The first config repo, from which steps
16 to 21 are extracted, has since chosen Flux as its GitOps engine and the Pulumi Kubernetes
Operator instead of Crossplane. Extracting from that code while the plan prescribes other tools
would leave the harness either with code nothing runs or with a plan the code contradicts.

## Decision

- **The GitOps engine is a `Platform` slot.** The harness fixes what any engine must do: pull the
  committed render from `main`, no plugin in the cluster, nothing pushes to it, the pin file
  joined by kustomize. The platform binds one engine in `platform.ts`; the constructs reach its
  objects only through a typed builder of that binding.
- **The infra operator is a `Platform` slot.** The harness fixes that resources outside the
  cluster are reconciled from the cluster out of resources the constructs render, and that nothing
  in the cluster composes them further. The platform binds one operator and its provider.
- **The first bindings are the first product's choices:** Flux and the Pulumi Kubernetes
  Operator. Argo CD, and Crossplane with Managed Resources only, fill the same slots.
- Everything else in [0007](0007-platform-tooling.md) stands: Pulumi for a minimal bootstrap,
  cdk8s, Kyverno, the External Secrets Operator, kustomize only for the pin file, Gateway API and
  core `NetworkPolicy`, TypeScript everywhere, `check` red for XRDs and Compositions.

## Reasons

- Steps 16 to 21 are extracted from code that already runs; the slot lets the harness ship what
  the first config repo runs without excluding the tools another user runs.
- The constructs stay the one abstraction either way: the PR shows the final resources whatever
  engine syncs them and whatever operator reconciles them.

## Consequences

- The vendor-name rule allows the engines and operators the harness ships a binding for, beside
  the prescribed tools.
- A second binding (Argo CD, Crossplane) is built only when a user needs it.
- The skill `gitops-argocd` of [0006](0006-deploy-through-a-config-repo.md) becomes `gitops`.

Details: [plan, section 16](../plan/platform.md).
