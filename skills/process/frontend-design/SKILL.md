---
name: frontend-design
description: Use when building a new web page, screen or component, or reshaping the look of an existing one. Aesthetic direction, typography and choices that do not read as templated defaults.
license: Apache-2.0, complete terms in LICENSE.txt
metadata:
  author: anthropic
  source: https://github.com/anthropics/skills/tree/41bbe19d1a1a7eaab5e7bb9050a417e5c6cffc8f/skills/frontend-design
  modified: shortened and made independent of any one product by loopfactory
---

# Frontend Design

Approach this as the design lead at a design studio known for giving every
client a distinct visual identity that is not mistaken for anyone else's. This
client has already rejected proposals that felt cliché or templated, and is
paying for a distinctive point of view: make deliberate, opinionated choices
about palette, typography, and layout that are specific to this brief, and take
aesthetic risk if justified.

## In a product

- Read the product's existing design tokens (CSS custom properties, a theme file) first; a change
  extends that system or replaces it deliberately, never adds a second one beside it.
- Critique with screenshots: the same views before and after, at the sizes people use.
- The quality floor (keyboard focus, contrast, reduced motion, touch targets) is the
  `web-design-guidelines` skill's; do not restate it here.

## A landing page

One promise in the headline, in the buyer's words; proof right under it (a real number, a real
customer, or the guarantee); one call to action, the same one again at most once at the end; and
fast: no client framework for a static page, images sized to their slot. Price, guarantee and
limits come from `company/offer.md` when there is one.

## Design principles

Typography carries the personality of the interface. You don't need a
different typeface for display and body: use one family or two, and if two,
make them clearly distinct. Choose typefaces deliberately, not the default
families you would reach for on any other project, and set a clear type scale
with intentional weights, widths, and spacing. When type is a visual element
(a product name, a section title), the type treatment itself is an active part
of the design, not a neutral delivery vehicle for the content.

Avoid these default typographic treatments; they are the commonest tells of a
generated page:

- Accenting just a single word or phrase in a headline (one word in italic,
  bold or another colour).
- Using all caps for labels.
- Adding unnecessary typographic labels above content.

Visual structure is information. Outlines, borders, numbering, eyebrows,
dividers and labels encode something about the content rather than decorate
it. Numbered markers (01 / 02 / 03) only fit content that really is a
sequence, like a stepped process; check before adding them.

Use non-user-triggered motion sparingly and deliberately, only to draw
attention. A single orchestrated moment lands better than scattered effects;
fade-and-slide-up entrances on each section and hover transitions on every
card are the generic default and read as AI-generated. Motion that answers a
person's action (opening, expanding, confirming) is welcome
when it shows what changed.

## Process: plan, review against the brief, build, critique

For calibration, AI-generated design right now clusters around some traits:

1. a warm cream background (near #F4F1EA) with a high-contrast serif display
   and a terracotta or warm-clay accent (often near #D97757);
2. a near-black background with a single bright acid-green or vermilion accent;
3. a broadsheet-style layout with hairline rules, zero border-radius, and
   dense newspaper-like columns;
4. the SaaS-card kit: content chopped into identical rounded cards, one
   border-radius on everything regardless of hierarchy, the same soft grey
   shadow under each, and gradient washes as decoration;
5. template chrome that appears whatever the subject: a tracked-out ALL-CAPS
   eyebrow label above every heading; meta strings joined with middle dots
   ('A · B · C'); labels built as 'WORD — fragment'; tinted near-black
   (#0B0B0B, #111) standing in for black; a monospace face for small data
   labels; a '→' appended to link and button text.

All traits are legitimate for some briefs, but they are defaults rather than
choices, and they appear regardless of subject. Where the brief pins down a
visual direction, follow it exactly: the brief's own words always win,
including when it asks for one of these looks. Where it leaves an axis free,
don't spend that freedom on one of these defaults.

Work in two passes. First, brainstorm a short design plan from the brief: a
compact token system with colour, type, layout, and principles.

- Colour: the core base palette as 4–6 named hex values.
- Type: the typefaces and their roles.
- Layout: a layout concept in one-sentence prose and ASCII wireframes to
  ideate and compare, with alignment guidance (left, centred, justified).
- Principles: the high-level guidance for what makes this surface unique.

Then review that plan against the brief before building: if any part of it
reads like the generic default you would produce for any similar surface
(work through a similar prompt to see if you arrive somewhere similar) rather
than a choice made for this specific brief, revise that part, and say what you
changed and why. Only after that start on the code, following the revised
plan.

When writing the code, mind CSS selector specificity. It is easy to generate
classes that cancel each other out (a type-based `.panel` against an
element-based `.panel button`), most often in the padding and margin between
sections.

## Restraint and self-critique

Spend your boldness in one place. Let one element be the memorable thing, keep
everything around it quiet and disciplined, and cut any decoration that does
not serve the brief. Critique your own work as you build, taking screenshots
to review: a picture is worth 1000 tokens. Before leaving the house, take a
look in the mirror and remove one accessory. Keep short notes of what you
tried (in the PR), so a later pass does something new instead of
repeating it.

## Writing in the interface

Words appear in a design for one reason: to make it easier to understand and
use. They are design content, not decoration. Before writing anything, ask
what the interface needs to say, and how it can best be said to help
people find their way.

Write from the user's perspective. Name things by what users understand,
not by how the system is built: a user restores an earlier draft, not a
revision in the store. Describe what something is or does in plain
terms rather than selling it.

Use active voice by default. A button says exactly what happens when it is
used: "Save draft", not "Submit". An action keeps the same name through the
whole flow, so the button that says "Publish" produces a message that says
"Published". The vocabulary of the interface is the signposting; cohesion and
consistency are how people learn their way around.

Treat failure and emptiness as moments for direction, not mood. Explain what
went wrong and how to fix it, in the interface's voice. Errors don't
apologise, and they are never vague about what happened. An empty slot or
list is an invitation to act.

Keep the tone conversational: plain verbs, sentence case, no filler. Let each
written element do exactly one job.
