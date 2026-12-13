---
type: plan
title: "Security rule catalog"
---

# 17. Security rule catalog

The security rules of the harness are one catalog in TypeScript
([ADR 0008](../decisions/0008-security-rule-catalog.md)). It is built with the platform ([step 18](build/step-18-security-rules.md)) and
is wider than Kubernetes: the workflow and secret rules that `check` already has get catalog
entries then.

## 17.1 One file per rule

`rules/<id>/rule.ts` states the rule once; its enforcements and examples sit beside it.

```ts
export default defineRule({
  id: 'SEC-003',
  title: 'A container never runs privileged or with host access',
  severity: 'high', // high: denied and a lint error; low: reported and a warning
  rationale: 'A privileged container is root on the node and reaches every tenant.',
  targets: {
    policy: './policy.ts', // a Kyverno policy, authored in TypeScript
    types: { construct: 'WebApp', proof: './types.test-d.ts' },
    // no code target: the rule has no meaning in source code
  },
  examples: {
    allowed: ['./allowed/web.app.ts'],
    forbidden: ['./forbidden/privileged.raw.ts'], // raw cdk8s, going around the constructs
  },
});
```

## 17.2 Three enforcement targets

| Target | What it is | Who it stops | A security boundary? |
|---|---|---|---|
| **Kyverno policy** | A policy authored in TypeScript (cdk8s with Kyverno's CRDs as typed classes) and rendered to one committed YAML file. The Kyverno CLI runs that file in CI on the rendered manifests, and Kyverno enforces the same file in the cluster | Everyone, at the PR and at admission | **Yes**, the only one against an untrusted party |
| **Code rule** | An Oxlint rule or a `check` rule, where the rule means something in source: no secret literal, no raw Kubernetes object in an app file, no unsafe trigger in a workflow | The author and his agent, before the commit | No. A foreign repo can switch it off |
| **SDK types** | The construct's props cannot express the unsafe setting. The proof is a type test: the forbidden call must not compile | The honest author, at the keystroke | No. Raw cdk8s goes around it |

A rule claims the targets where it has a meaning. For the policy target, "one rule, two enforcement
points" holds exactly: one file, authored once, read by the CLI in CI and synced by the GitOps engine into
the cluster. The policy envelope (what it matches, its action, its exceptions) is typed; the
expression inside stays a string that only the examples test.

| Rule | Policy | Code | Types |
|---|---|---|---|
| No privileged container, host network, host path or added capability | yes | on the constructs' own source | yes |
| No secret value in a repo | no `kind: Secret` among the manifests the GitOps engine applies ([17.5](#175-kyverno-in-the-cluster)), no literal-looking `env` value | the secret scan; a lint on literal-looking values | `secrets` takes names only |
| Requests and limits are set | yes | no | required props |
| Images come from the tenant's registries, pinned by digest | yes | no | partly |
| Host and secret store stay inside the tenant | yes, namespaced per tenant | no | computed, not typed in |
| No raw Kubernetes object in an app file | covered by the rules above | yes | n/a |
| Workflows: no unsafe trigger, pinned SHAs, read-only token | no | `check` rule | n/a |

An example is a small TypeScript app file and serves every target the rule claims: an allowed
example compiles, lints clean and its synthesized YAML passes the policy; a forbidden example
written with the constructs must not compile; a forbidden example in raw cdk8s compiles, is flagged
by the code rule if there is one, and its YAML is denied.

## 17.3 What `check` verifies

1. Every rule claims at least one target, and a `high` rule about deployed objects claims the
   policy target.
2. Every claimed target exists and names the rule's id: the policy as an annotation, the lint rule
   in its metadata, the type test as a file.
3. There is no orphan: every shipped policy and every security lint rule names a catalog id.
4. The examples behave: allowed passes and forbidden fails in each claimed target.
5. The committed policy YAML equals what the catalog renders.
6. Severity maps to the action: a `high` rule denies. The rollout of [17.5](#175-kyverno-in-the-cluster) is the one exception: a
   policy that still only reports carries a dated rollout entry in its rule file, and `check` is
   red once that date has passed.

A rule is added test first, like every prompt text: with a forbidden example that passes before
the rule exists and fails after.

## 17.4 A catalog, not a shared DSL

A lint rule inspects a TypeScript syntax tree and a policy inspects a JSON object, so a common
language would be the small intersection of both, and few rules have both meanings. A compiler
with two back ends would have to follow Kyverno's API and Oxlint's alpha plugin API, and a bug in
it would be a silent gap in every rule. In the catalog a gap is one rule, and its example shows it.
What is shared is what matters: one id, one rationale, one severity, one set of examples, and for
the policy one file with two enforcement points. Small helpers (a snippet library for pod checks, a
function that builds the policy envelope) give most of the reuse.

## 17.5 Kyverno in the cluster

- **Rollout.** On a cluster every policy starts by reporting only, recorded as the dated rollout
  entry of [17.3](#173-what-check-verifies) point 6. It is switched to deny once a background report shows no violation, and
  at the latest by that date. In CI the same policy denies from the first day. System namespaces
  and those of Kyverno and the GitOps engine are excluded by the shape.
- **Secrets at admission.** The secret operator must create `Secret` objects, so "no
  `kind: Secret`" cannot hold for every write. In CI it holds for everything in the built
  manifests. At admission it is scoped to what the GitOps engine applies and excludes the secret operator's
  service account. The rule carries an allowed example for a Secret that the operator creates and
  a forbidden one for a Secret among an app's manifests.
- **Webhook risk.** An admission webhook is in the path of every write. A spike before [step 18](build/step-18-security-rules.md)
  tries two mitigations: letting the API server enforce the simple validations in-process from
  generated admission policies, and sizing and excluding so that an unavailable Kyverno cannot
  block the add-ons that repair it. Which of the two enforces simple validations is decided after
  that spike ([section 20](unverified.md)).
- **Per-tenant policies** are instances of a catalog rule with parameters (hosts, registries,
  store). The `Tenant` construct renders them as namespaced policies, and each carries its rule's
  id, so point 3 of [17.3](#173-what-check-verifies) holds for them.
- **Pod Security admission** stays on as the `restricted` namespace label. It costs nothing and
  overlaps with the first rule on purpose. It is not an enforcement target; the catalog entry
  mentions it as a note.

Up: [plan](index.md).
