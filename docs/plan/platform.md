---
type: plan
title: "Platform and deploy"
---

# 16. Platform and deploy

Apps that run on a cluster are deployed GitOps-style through a **separate config repo**
([ADR 0006](../decisions/0006-deploy-through-a-config-repo.md)) that is built with a fixed tool layer
([ADR 0007](../decisions/0007-platform-tooling.md)). The harness prescribes the tools and ships the
generic parts. It never prescribes a provider, and nothing about a particular hoster, cluster or
domain is in the harness. All of this is built after v0.1.0 (steps [16](build/step-16-deploy-checks.md) to [21](build/step-21-capabilities.md)), by extraction from a
config repo that already runs a cluster.

## 16.1 Tools are prescribed, providers are the user's

| Tool | Used for |
|---|---|
| **Pulumi** (TypeScript) | A minimal bootstrap only: network, cluster, the GitOps engine, and the one credential the secret operator starts from. Pulumi stops there |
| **cdk8s** (TypeScript) | Everything inside the cluster: add-ons, tenants, apps, policies and the infra operator's resources are constructs, rendered to YAML |
| **A GitOps engine** (a slot) | Syncs the committed, rendered YAML from `main`. No plugin runs in the cluster, and nothing pushes to it |
| **kustomize** | Only to join the rendered files with the pin file ([16.4](#164-the-deploy-contract)). The GitOps engine builds it natively; CI builds the same output for its checks |
| **Kyverno** | The policy engine, in CI (its CLI on the built manifests) and in the cluster (admission), from the same policy files ([section 17](security-rules.md)) |
| **External Secrets Operator** | The secrets interface: a workload names a secret, the operator fetches the value from the user's backend |
| **An infra operator** (a slot) | Resources outside the cluster (a bucket, a DNS record, a managed database), reconciled from the cluster out of resources that cdk8s constructs render. No abstraction inside the cluster ([16.5](#165-constructs-capabilities-and-the-infra-operator)) |
| **Gateway API** and core `NetworkPolicy` | The ingress and network interfaces the constructs emit |

**The GitOps engine and the infra operator are slots**, not prescribed tools
([ADR 0010](../decisions/0010-gitops-engine-and-infra-operator-as-slots.md)): the platform binds
each in `platform.ts`, and the constructs reach it only through that binding. The first product
chose Flux and the Pulumi Kubernetes Operator; Argo CD and Crossplane Managed Resources fill the
same slots.

**The user chooses every provider**: cloud or hoster, operating system and Kubernetes distribution,
secret backend, DNS, domains, registry, certificate issuer, the controllers behind Gateway API and
`NetworkPolicy`, and the Pulumi state backend. The harness offers no provider menu and ships no
provider template or provider skill; a user's provider knowledge is a skill in his own config repo.

**Everything is TypeScript.** The config repo is written in TypeScript (cdk8s and Pulumi) and is
held to the same engineering rules as any app repo: the shared lint and format configs, strict
types, tests, `check`, small PRs and a blind review. Kubernetes YAML is only generated: rendered by
a command, committed, checked for staleness, never edited by hand. That includes the Kyverno
policies. The one YAML file that is not rendered from TypeScript is the pin file ([16.4](#164-the-deploy-contract)), which only
a command or the dependency bot writes.

**Rendered YAML is committed.** The committed render is what the GitOps engine reads and what a reviewer
reads, so no bot has to post a diff and a deploy never depends on a render step at sync time. The
cost is generated files in diffs and an occasional merge conflict in them.

## 16.2 Three places

| Place | Holds | Who owns it |
|---|---|---|
| **The harness** (public) | The `platform` and `service` shapes; a typed `Platform` interface with one slot per provider choice; generic constructs written against it (`loopfactory/k8s`); a generic Pulumi `Bootstrap` component; the commands `deploy render`, `check`, `add-app`, `pin`, `propose`; two reusable workflows (image build, deploy check); the security rule catalog ([section 17](security-rules.md)); the skills `cdk8s-typescript`, `deploy-contract`, `gitops`, `pulumi-typescript`, `platform-onboarding` | loopfactory |
| **A platform repo** (the config repo, made from the `platform` shape; private where its content is) | Everything specific to one installation: `infra/` (the user's Pulumi program and the bootstrap call), `platform.ts` (the slot values), `addons/`, `tenants/`, `apps/`, the rendered YAML, the pin files, the GitOps engine's objects, the rendered policies | The platform owner |
| **A product repo** with a `service` project | The app, its image build, one line naming its platform (`deploy: { platform, app }` in `harness.config.ts`), and, depending on the placement ([16.4](#164-the-deploy-contract)), its own deploy definition | The app's owner |

## 16.3 Provider slots

One file, `platform.ts`, implements the `Platform` interface. A missing slot is a type error, so
`check` is red until the user has answered.

| Slot | The harness fixes | The user supplies |
|---|---|---|
| Hosting, machines, OS, distribution, CNI, storage driver | Pulumi as the tool; the type `ClusterOutputs` (kubeconfig, Kubernetes version, architectures) the program must export; state lives outside the cluster | The whole program, `infra/cluster.ts`. The shape writes a stub that exports the typed outputs and throws |
| Bootstrap | A component `Bootstrap(cluster, { repo, path, charts })` that installs the bound GitOps engine from a pinned chart, points it at the repo, and writes the one Secret with the backend identity the secret operator starts from. The secret operator and the infra operator are add-ons | Chart versions (pinned, bumped by the dependency bot), the name of the repo credential, and that identity, from the wrapper's environment |
| GitOps engine | Pull from `main`, committed render, a typed builder for the engine's objects per app and environment, no plugin in the cluster | Which engine, bound in `platform.ts` |
| Credentials for `pulumi up` | They arrive as environment variables from a wrapper command, never from a file in the repo | The wrapper command |
| Secret backend | ESO as the interface; `SecretRef` and a store per tenant | The ESO provider block, passed through and typed by the imported CRD |
| Registry | Images are immutable, pinned by digest, built for the architectures the cluster names | Allowed image patterns per tenant, an optional pull-secret name |
| Domains and DNS | A host is computed, never typed in an app file | The function `hostFor(app, env, preview?)` |
| Certificates | TLS ends at the gateway; constructs emit no certificate object | A gateway that already serves TLS, however its certificates are issued |
| Ingress and network | `HTTPRoute` and core `NetworkPolicy` only | Any controller and CNI that implement them, installed as add-ons |
| Storage | A named class per purpose | The class names |
| Infra operator: resources outside the cluster | The capability constructs and their props ([16.5](#165-constructs-capabilities-and-the-infra-operator)); the operator reconciles what the constructs render | Which operator, and which of its resources each capability is bound to |
| Kubernetes version and CRDs | `check` validates against what the platform pins | The version and the CRD list, read by the one import run |

`/loopfactory:new-app <name> platform` asks one question per slot that needs a decision, writes the
answers into `platform.ts` and leaves the infra stub for the user's own program.

That the shape works unchanged for another user is tested in the harness: two fixture platforms
with different invented slot values render the same fixture apps and both pass `check`; a test
asserts which kinds the constructs emit; and a `check` rule fails on any provider or vendor name in
`k8s/`, `shapes/`, `skills/` and `rules/`, with an allowlist that holds only the prescribed tools
of [16.1](#161-tools-are-prescribed-providers-are-the-users) and the GitOps engines and infra
operators the harness ships a binding for.

The cost of this rule: a new user writes his cluster program himself, and the first cluster is the
hard part. The harness helps with the contract, the bootstrap and the checks, not with the
provider.

## 16.4 The deploy contract

1. **The app repo produces one thing: an OCI image**, immutable, in the app's own registry
   namespace, tagged per merge and `vX.Y.Z` per release. Pods run by digest.
2. **The app declares needs by name**: port, health path, resources, environment names, secret
   names, schedule. It never names a cluster, a namespace it does not own, a secret store or a
   certificate.
3. **Rendered manifests live at one `(repo, path)`**, plain YAML, committed, checked for
   staleness.
4. **The platform repo registers the app** and alone decides namespace, quota, network, hosts and
   secret store.
5. **The version is a pin file** beside the rendered files: a kustomize file with one `images:`
   entry. One seam serves the dependency bot, the `deploy pin` command and previews, and a version
   bump never needs a re-render.
6. **A merge to the platform repo's `main` is the deploy.**

Three placements satisfy the contract:

| | platform-held | app-declared | app-held |
|---|---|---|---|
| Where the app file lives | In the platform repo (`apps/<app>/app.ts`) | In the app repo; its CI synthesizes without cluster access, and `deploy propose` opens a PR with the YAML in the platform repo | In the app repo, with its rendered YAML; the platform repo holds only the GitOps engine's object for it and the tenant fence |
| Who can change what runs | The platform owner, by merging | The platform owner, by merging | Whoever merges in the app repo, inside the tenant's project and fence |
| What the platform repo executes | The owner's own code | Nothing foreign: what arrives is data | Nothing |
| Fits | The owner's simple services; the default of the `service` shape | **Foreign apps** | The owner's app whose manifests change with its code |

A new version reaches the platform repo without any app repo holding a write credential for it:
the dependency bot runs on the platform repo and updates the pin (default for platform-held and
app-declared apps), or a trusted session runs `loopfactory deploy pin <app> <env> <tag>` (default
for app-held apps). Because the pin sits outside the rendered files, both write the same file.

Environments are directories and namespaces in one cluster; promotion is a pin PR, merged by the
platform owner. Previews are opt-in per app, fenced like a tenant, never built for forks, and off
for foreign apps until the platform owner enables them for a tenant.

App-declared synthesis must not need a private value. The platform repo publishes a small,
non-secret profile (gateway reference, host rule, store naming rule, storage classes,
architectures) to the people who may read it; the harness's own constructs stay public and free of
values.

## 16.5 Constructs, capabilities and the infra operator

An app file is one construct call of about ten lines and passes no platform value, because the
platform repo binds the generic constructs to its `Platform` once.

| Construct | Renders | Fixed defaults |
|---|---|---|
| `WebApp` | Deployment, Service, `HTTPRoute` on the platform's gateway, a disruption budget above one replica | Non-root, read-only root filesystem, all capabilities dropped, default seccomp profile, no service account token, requests and limits required, probes from the health path, host from `hostFor` |
| `Worker`, `CronJob` | Deployment without a route; CronJob with no overlap, history limits and a deadline | The same pod defaults |
| `SecretRef` | One `ExternalSecret` per name against the tenant's store | A name only; no value, no other store |
| `Tenant` | Namespaces per environment, quota, limit range, default-deny network policy, Pod Security labels, the tenant's secret store, its scope in the GitOps engine, its namespaced policies | Platform repo only |
| In-cluster services, for example `Postgres` | The plain resource of the operator the platform chose | The platform binds the operator; the app names a size |
| Outside resources, for example `Bucket` | The resources of the infra operator the platform chose, plus the `ExternalSecret` for the credential | The platform binds the operator and its provider |

**The TypeScript constructs are the abstraction.** The infra operator gets only resources the
constructs render; nothing in the cluster composes them further. With Crossplane that means
Managed Resources only: no XRDs, no Compositions and no composition functions, and `check` is red
for those kinds in rendered output. Where a capability has two implementations (an operator here, a
managed service elsewhere), the platform binds another implementation in `platform.ts` and
re-renders; the app file does not change. The PR then shows the final resources, and one render
step, in CI, decides what exists.

What this gives up: nothing in the cluster re-composes an abstract claim, so app YAML is not
portable between clusters as it stands (the app file is), and changing an implementation for all
apps is a re-render and a PR, not a change inside the cluster.

Workloads, routes and secrets never go through the infra operator: a Deployment, an `HTTPRoute` and an
`ExternalSecret` are already portable interfaces.

The constructs ship as a subpath export of the harness package (`loopfactory/k8s`), pinned by the
harness tag, with cdk8s as an optional peer dependency. Only the construct library imports
cdk8s-plus, whose package name changes with the Kubernetes version; app files never do.

## 16.6 Checks without cluster credentials

| Check | Tool |
|---|---|
| Types and synthesis | `tsc`, `cdk8s synth` |
| The committed YAML is what the code renders | `deploy render --check`, with the base branch's library and lockfile |
| Path rule | The first job, run from the base branch's code before any install: a PR from outside may touch only its own app's paths |
| What will be applied | `kustomize build` per app and environment, so render and pin together. The digest lives only in the pin file, so the next two checks read this output, not the rendered files alone |
| Schema | A manifest validator against the pinned Kubernetes version and the imported CRDs, the infra operator's included |
| Policy | The Kyverno CLI over the same built output, with the policy files the cluster enforces ([section 17](security-rules.md)) |
| No secret can leak | The platform repo holds no Actions secret; `check` asserts the list is empty |

A comparison against live state needs a cluster credential and is therefore never a PR check.
The GitOps engine pulls with a read-only key; Pulumi runs on the platform owner's machine.

## 16.7 Foreign apps

Someone with little cluster experience adds an app like this: the platform owner adds a tenant
file; the contributor's app repo uses the `service` shape and publishes an image; he writes the
app file with `loopfactory deploy add-app`, and `deploy propose` opens a PR from his fork with the
rendered YAML; CI checks it without secrets; the platform owner reads the YAML and merges; the
GitOps engine syncs. Later versions arrive as pin PRs.

| Threat | Control |
|---|---|
| CI leaks a secret to a PR | There is none to leak ([16.6](#166-checks-without-cluster-credentials)). Workflows use `pull_request`, a read-only token and actions pinned by SHA |
| Foreign code runs in the platform repo's CI or on the owner's machine | The app-declared placement: only YAML arrives. The path rule is the first CI job and runs from the base branch's code before anything is installed; a PR that touches anything outside its app's paths fails it and is reviewed as code |
| A manifest escapes its tenant | Policies on the YAML in CI and at admission: only the tenant's namespaces, no cluster-scoped kind, no `kind: Secret` (at admission scoped as in [17.5](security-rules.md#175-kyverno-in-the-cluster)), no privileged or host setting, resources set, images only from the tenant's registries and pinned by digest, hosts and secret store inside the tenant. In the cluster also the tenant's scope in the GitOps engine, Pod Security `restricted`, quota and default-deny network policy |
| A foreign app reads another tenant's secrets or cookies | One secret store and one backend identity per tenant; foreign apps get hosts under a registrable domain of their own |
| A contributor merges or pushes | The platform repo lives in an organization where contributors hold the Read role and work from private forks; on a personal account every collaborator can push |
| The image changes after review | The pin carries the digest |
| Injected text in a foreign PR steers an agent | [Section 14](security.md) applies unchanged |

Defaults the shape starts with, each changeable by the platform owner: pin PRs are merged by the
platform owner only; foreign images must be public; previews for foreign apps are off.

## 16.8 What stays out of the harness

- Any provider or vendor choice, in code, shapes and skills alike.
- Any domain, host pattern, cluster name, address plan, account, registry path, tenant name or
  secret-store name; the `platform.ts` values, the Pulumi program, the GitOps engine's objects and every
  rendered manifest of a real installation.
- Telemetry, rollout rules and anything else one product needs on its cluster: those are add-ons
  or app-held definitions of their owner.
- Fixtures use invented values (`example.test`, tenant `acme`).

Up: [plan](index.md).
