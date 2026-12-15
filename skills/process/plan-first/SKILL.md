---
name: plan-first
description: Use before a change with meaningful logic or risk, a multi-step feature or a refactor, and whenever the user asks for a plan.
---

# Plan first

Before a change with meaningful logic or risk, give a short plan, then go on within the scope the
user authorized. Ask for approval only where a stop condition applies and no authorization exists.

## The light lane

An experiment page (copy, layout, one form or button, no logic beyond it, no data but the form's)
needs no plan, no prototype question and no tests up front: build it, run the check, ship it. The
check and CI still run. Anything with logic leaves the lane.

## The plan

- A few bullets, not a spec: what changes, in which order, and how it is verified.
- One task is one reviewable pull request; order tasks so each builds on the ones below it, and
  mark the ones that can run in parallel.
- Nothing speculative: no feature, parameter or abstraction the request does not need.

## Asking the owner

- First say in two sentences what the thing is for and what breaks without it.
- Then ask **at most two** closed questions, each with your recommended answer and its reason.
  Everything else you decide yourself and list as an assumption the owner can overrule.
- Look up what the code or the docs can answer instead of asking it.
- For a new page, screen or visible behaviour, one question is whether the owner wants a
  prototype first, or several variants; a backend-only change skips it. On a yes, each variant
  is an HTML design artifact, built side by side by parallel agents in distinct directions, and
  lists its design tokens (colours, radius, fonts, spacing; shadcn variable names). The owner
  comments and picks one, no Figma; its tokens and components guide the build, which starts only
  then.
