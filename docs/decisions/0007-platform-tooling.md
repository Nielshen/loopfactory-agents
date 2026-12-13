---
type: decision
title: Platform tooling in TypeScript, Crossplane without XRDs
status: accepted
date: 2026-12-02
---

# 0007. Platform tooling in TypeScript, Crossplane without XRDs

Amended by [0010](0010-gitops-engine-and-infra-operator-as-slots.md): the GitOps engine (Argo CD
here) and the infra operator (Crossplane here) are `Platform` slots.

## Context

[0006](0006-deploy-through-a-config-repo.md) decided that apps are deployed through a separate
config repo. It left open which tools that repo is built with, how far the harness may prescribe
them, and how an app asks for something it needs (a database, a bucket) without knowing the
cluster. The harness is public, so it must work for a user with another hoster, another secret
backend and other domains.

## Decision

- **The harness prescribes the tools, never a provider.** Prescribed: Pulumi, cdk8s, Argo CD,
  Kyverno, the External Secrets Operator and Crossplane, with kustomize only to join rendered
  files and pin file, and Gateway API and core `NetworkPolicy` as the ingress and network
  interfaces. The user's choice: cloud or hoster,
  operating system and distribution, secret backend, DNS, domains, registry and certificate
  issuer. Each choice is a typed slot in one file of the config repo.
- **Pulumi only for a minimal bootstrap**: network, cluster, Argo CD, Crossplane, and the one
  credential the secret operator starts from. Everything after that, the secret operator and
  Kyverno included, is a Kubernetes resource that Argo CD syncs.
- **Everything in the config repo is TypeScript** (cdk8s and Pulumi), under the same engineering
  rules as any app: lint, types, tests, `check`, review. Kubernetes YAML is only generated; the
  render is committed and checked for staleness.
- **Crossplane only through Managed Resources that cdk8s constructs compose.** No XRDs, no
  Compositions, no composition functions. The TypeScript constructs are the abstraction: a
  capability with two implementations is one construct that the platform binds to one of them.
- **In-cluster services are plain operator resources** emitted by the constructs, for example a
  Postgres cluster of the operator the platform chose.
- **Kyverno is prescribed in CI and in the cluster**, from the same policy files
  ([0008](0008-security-rule-catalog.md)).

## Reasons

- One language and one set of checks for apps, infrastructure, manifests and policies; an agent
  and a reviewer read the same kind of code everywhere.
- With constructs as the abstraction there is one render step, in CI, and the PR shows the final
  resources. A Composition would add a second render inside the cluster, whose result the PR does
  not show, plus function pods and a second language to keep up to date.
- Managed Resources still give what Crossplane is good at: an outside resource is reconciled
  continuously from the cluster, and it is reviewed and synced like everything else.
- A small bootstrap keeps what must be run by hand with credentials small.
- Prescribing tools makes shapes, constructs, checks and skills possible at all; leaving providers
  open is what lets someone else use them unchanged.

## Consequences

- App YAML is not portable between clusters as it stands; the app file is. Changing an
  implementation for all apps is a re-render and a PR.
- Crossplane, Argo CD and Kyverno run on every cluster built from the shape, also a small one.
  Their footprint is unmeasured.
- An outside resource needs a maintained Crossplane provider for the user's hoster. What happens
  where none exists is open.
- A new user writes his own cluster program; the harness ships no provider code.
- `check` is red for hand-written manifests, for XRDs and Compositions in rendered output, and for
  a provider name in the harness's constructs, shapes, skills and rules.
- The pin file that carries an app's version is the one YAML file not rendered from TypeScript; a
  command or the dependency bot writes it. The digest lives only there, so CI checks schema and
  policy on the `kustomize build` output, not on the rendered files alone.

Details: [plan, section 16](../plan/platform.md).
