---
name: new-app
description: Use when the user wants a new app, product or project made with loopfactory, in a repo of its own or inside an existing one.
---

# New app

Where a new app lives is decided before anything is created: placement first, then one question,
then `new-app`. The command line does the work (`bunx loopfactory`); this skill orders it.

1. **Facts first.** Run `bunx loopfactory placement --facts`: read-only, no model, the facts of the
   owner's repos beside this one. Read every repo's `product` block.
2. **About the new app.** Take from the request what it gives: name, shape, one sentence on what it
   is and for whom, visibility now and later, whether it deploys on its own, which existing code it
   imports, which data or secrets it touches. Ask for what is missing in one message, together
   with step 4's question; never guess the data boundary.
3. **The rule runs as code.** `bunx loopfactory placement <app> <shape> --data <boundary>` with
   `--public-later`, `--deploys`, `--imports` as they apply. The one judgement is yours: whether
   the app is the same product as a host (same users and domain, released as one thing), from the
   two summaries; if so, add `--same-product <repo>` and say it is your judgement.
4. **Show and ask.** Show the table and the recommendation, then ask: confirm, own repo, or stop.
   Until the owner answers, create nothing: no `new-app --own-repo` or `--into`, no folder, branch,
   repo or file, no `gh repo create`.
5. **Create.** After the answer, `bunx loopfactory new-app <app> <shape> --summary … --domain …
   --data … --owner … --own-repo` (or `--into <repo>` from a task worktree of the host). It asks
   once more before it creates the GitHub repo; answer that only with the owner's yes.
6. **Then setup.** In the new repo, call the Skill tool with `setup`.

A repo that holds private data, or has `neverHost`, is never a host, whatever the summaries say.

## A website

A landing, waitlist or pre-order page that tests whether people want something is a website:
three questions at most, then live.

- Of what it is, for whom and its name, ask only what the request leaves open, in step 4's
  message.
- Everything else takes a safe default, listed as an assumption the owner can overrule: shape
  `bun-web`, private, deploys on its own, its own data boundary named after the app (its form
  collects e-mail addresses). A landing page of a product that has a repo is that product
  (`--same-product`). Missing pieces (privacy note, imprint) are warnings, not reasons to wait.
- Attach an experiment and name it in step 4's message: the hypothesis, one metric, a proposed
  threshold and an end date, written to `company/experiments/<slug>.md` before the page gets
  traffic (the `experiment` skill of the opt-in `loopfactory-startup` plugin, when installed).
- The page takes the light lane (`plan-first`).
