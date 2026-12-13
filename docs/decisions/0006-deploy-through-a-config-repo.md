---
type: decision
title: Deploy through a separate config repo
status: accepted
date: 2026-12-02
---

# 0006. Deploy through a separate config repo

## Context

Apps that run on a cluster need a way to be deployed that an agent can drive safely, that a
person without cluster experience can use, and that keeps one installation's specifics out of a
public harness.

## Decision

Deployment is GitOps through a separate config repo, prescribed by the harness as a generic
pattern and built after v0.1.0.

- **The harness** ships a `platform` shape (the config repo: a cdk8s app in TypeScript, rendered
  to YAML in CI, synced from `main` by a GitOps operator), a `service` shape (build and publish an
  image, then open a PR in the config repo that bumps the image tag), the deploy contract between
  the two, manifest rules in `check`, and two skills.
- **A platform repo** holds everything specific to one installation (provider, cluster, domains,
  ingress, certificates, secret store) and exports a small construct library, versioned by tag,
  with high-level constructs whose defaults fit that cluster.
- **Adding an app is one PR**: a generator writes an app file of about ten lines; CI renders the
  YAML, validates it and posts the diff; the platform owner reviews; the operator deploys after
  the merge.

## Reasons

- The desired state of the cluster is reviewed text in git, and a rollback is a revert.
- No CI job and no agent holds cluster credentials; only the operator applies.
- High-level constructs let someone deploy without knowing the cluster, and policy checks on the
  rendered YAML catch what the constructs do not.
- Keeping installation specifics in a separate repo is what allows the harness to be public.

## Consequences

- `check` in a config repo renders and validates: resources set, no privileged pods, one
  namespace per app with quota and network policy, pinned images, secrets by reference only.
- A PR from someone else is a foreign contribution: fork CI is render-only without secrets, the
  app file is read before CI is approved for a first-time contributor, and namespace isolation
  limits the blast radius.
- Two repos take part in every release of a service: the image is built in one, the tag bump is
  reviewed in the other.

## Amendment (2026-12-02)

The decision stands. These details changed with [0007](0007-platform-tooling.md):

- The generic constructs live in the harness (`loopfactory/k8s`). A platform repo exports no
  construct library; it only binds the constructs to its values through the `Platform` interface
  in `platform.ts`.
- The two skills became five (`cdk8s-typescript`, `deploy-contract`, `gitops-argocd`,
  `pulumi-typescript`, `platform-onboarding`).
- The manifest rules in `check` became Kyverno policies of the security rule catalog
  ([0008](0008-security-rule-catalog.md)), run in CI and enforced in the cluster.
- The rendered YAML is committed, so the review object is in the PR's files and CI posts no diff.
- A version reaches the config repo as a pin file that the dependency bot or a command updates.
  No service repo holds a credential for the config repo.
- The app file may also live in the app repo: a foreign app proposes only its rendered YAML, so
  the config repo never runs foreign code.

Details: [plan, section 16](../plan/platform.md).
