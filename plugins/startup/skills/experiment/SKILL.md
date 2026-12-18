---
name: experiment
description: Use when the founder wants to find out whether people want an idea, a page, a price or a feature, or when a running experiment ends and needs a decision.
---

# Experiment

One idea, one change, one number, one date. The file comes before any traffic, so the bar cannot
move to fit the result. Nothing here is a gate: the page can go live the same day.

## Start

1. **The file first**, before any page or flag: `company/experiments/<slug>.md`. Take what the
   founder's sentence gives and default the rest; ask nothing a default answers.

   ```markdown
   ---
   hypothesis: Bike shops pay 15 € a month for a repair-slot planner.
   change: Pre-order page /planner with one "Pre-order for 15 €" button
   metric: pre-orders / unique visitors
   threshold: 2 %
   started: 2027-01-04
   ends: 2027-01-18
   status: running
   ---
   ```

2. **Threshold:** the founder's number. If the sentence has none, write your proposal with its
   reason in one line, and say once: change it now; from the first visitor on it stays. Never
   present a number as an industry benchmark.
3. **End date:** two weeks from today unless the founder says otherwise.
4. **Signal:** money or a commitment (a pre-order, a booked call) says more than an e-mail on a
   waitlist. Say which one this experiment measures.
5. **Build the change** after the file: copy, layout, one form or button, no logic beyond it.
   Two variants are two pages or one flag, and two counts in this file.
6. **Warnings, not blocks:** name what is still missing before real visitors come (a privacy note
   on the form, an imprint where the law asks for one, the counter behind the metric). The
   founder decides whether to ship without it.

## Decide

When `ends` has passed, or the founder asks:

1. Take the numbers from the founder or from the `analyst` agent; never estimate one.
2. Compare them with the threshold as written. `hypothesis`, `metric` and `threshold` are never
   edited after the start; a new bar is a new experiment.
3. Fewer than about 10 conversions in all (or per variant): say the sample is too small to tell,
   and offer to extend `ends` once or to decide on judgement, marked as such.
4. Propose `go`, `change` or `stop`, with the reason in one line. When the founder has said what
   to do or asked you to close it, record it: set `status` to the decision and append

   ```markdown
   ## Decision 2027-01-19
   change: 6 pre-orders from 940 visitors (0.6 %), below the 2 % threshold; all 6 came from the
   e-mail list.
   Next: the same page, sent to the e-mail list only.
   ```
