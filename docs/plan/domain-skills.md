---
type: plan
title: "Domain skills"
---

# 12. Domain skills

Hard-won knowledge about tools sits in the lessons of the first two apps. The first generic
extractions, each written only after its case has gone red without it:

1. **babylon-rendering**: winding when geometry comes from a right-handed builder, floating origin
   with a second scene or render target, layered render targets, device pixel ratio, batched or
   instanced draws tested through the whole member lifecycle.
2. **browser-canvas-testing**: driving a canvas app with the Playwright CLI: a debug hook instead
   of snapshots, small output, browser slots, the players' resolution, frame times per shown frame
   after the scene settles.
3. **manifold-3d-cad**: recipes for a Manifold kit: merged collinear rings, carrying changes by
   vertex identity, golden files, handing meshes to a renderer.
4. **android-device-testing**: an emulator over adb: one runner per emulator, label-only views
   vanish from the dump, never switch the network off, responder props steal scrolling, builds
   must not run beside a device suite.
5. **expo-with-bun**: native modules in Bun tests, the path alias under the root type check,
   platform files behind an interface.
6. **cdk8s-typescript**: one import for all pinned CRDs, secrets through an external secrets
   operator, settle where a thing runs before building for it. Ships with [step 16](build/step-16-deploy-checks.md), beside the
   platform skills of [section 16](platform.md) (`deploy-contract`, `gitops`, `pulumi-typescript`,
   `platform-onboarding`).
7. **tests-under-load**: test and heavy slots on one machine, injected clocks instead of timing
   thresholds, rerun alone before reasoning about a flake, performance runs alone, long commands
   in the background instead of polling.
8. **look-review**: taste rounds as full options, with reusable capture views.

Product-specific knowledge (a product's debug API, its data import rules, its recipes) stays in
the product repo as a skill that extends one of these.

Up: [plan](index.md).
