---
type: decision
title: Startup skills ship as an opt-in second plugin
status: accepted
date: 2026-12-15
---

# 0011. Startup skills ship as an opt-in second plugin

## Context

The harness holds coding process only. A founder who builds with it also has to find out
whether anyone wants the product, shape an offer, find customers and answer them. With a coding
agent a page or a feature is live within the day; what is missing is the loop from an idea to a
number and a decision, and guidance that fits into that loop without slowing it.

## Decision

- **A second plugin, `loopfactory-startup`,** in the same marketplace, under `plugins/startup/`.
  It is opt-in: the harness never enables it, so a coding session pays nothing for it.
- **Skills:** `experiment` (hypothesis, one change, one metric, a threshold set before traffic, an
  end date, then go, change or stop with the numbers), `offer` (the offer as data, reviewed
  against the value equation), `positioning` (a skippable interview that ends in a draft),
  `weekly-review` (the Monday card), `growth` (the bottleneck and one experiment, the four lead
  channels), `support-reply` (a draft a person sends, a one-click verdict, testimonials only with
  consent).
- **One agent, `analyst`,** read-only, answers with figures and their sources and never passes on
  personal data: business data does not enter a coding agent's context.
- **The harness meets it halfway:** a website form of `new-app` (three questions at most, safe
  defaults, an experiment attached) and `grill-me` as the interview the startup skills reuse. A
  light lane for experiment pages in `plan-first`, `plan` and `parallel-dispatch`, and a landing
  page note in `frontend-design`, were not added: their eval case (`landing-light-lane`) passed 3
  of 3 on the unchanged text, so the model already builds such a page without ceremony. The case
  stays as a regression test.
- **Guidance, never a gate:** every skill can be skipped, asks little, and turns missing pieces
  into warnings. The founder decides; the skills propose.
- **Its skills and agent are prompt text** like the harness's own: `prompt-tdd` covers them, and
  an eval loads the plugin when a case is tagged with one of them.

## Not built

- A CRM, a helpdesk, or a marketing automation suite.
- Ad platform integrations or ad buying.
- An A/B testing engine with statistics screens: two variants, two counts, and a note when the
  sample is too small.
- Scarcity or urgency without a real limit: no invented counters, no timers that restart.
- Invented, imported or polished reviews and testimonials.
- A public score of an offer or a founder.
- Stage gates, mandatory checklists or long questionnaires before building.

## Consequences

- The marketplace lists two plugins; a product enables the second in its own settings.
- The skills write plain files a founder owns (`company/experiments/`, `company/offer.md`,
  `company/positioning.md`); a product's own code may render them.
