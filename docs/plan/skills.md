---
type: plan
title: "Harness skills, product skills and domain skills"
---

# 11. Harness skills, product skills and domain skills

Same format everywhere. Harness skills arrive with the plugin, read-only and namespaced
(`loopfactory:<name>`). Product skills are files in the repo's `.agents/skills/`.

- **Extend.** The product skill's first line is: Call the Skill tool with `loopfactory:<name>`,
  then apply what follows. Below it stands only the product's delta (its debug hooks, budgets,
  file paths). The product skill never copies the harness text.
- **Override.** Rare. The product's `AGENTS.md` says "for X use `my-skill`, not `loopfactory:x`".
  Instructions outrank skills, so no merge mechanism is needed, and namespacing prevents name
  collisions.
- **Promote.** A lesson becomes a product skill once it has cost time twice. A product skill moves
  to the harness when a second product needs it or its content names nothing of the product. The
  move is one PR to the harness (product facts removed, into `in-progress` first, with its case
  red and green) and one PR to the product that shrinks its skill to the delta or deletes it.

Up: [plan](index.md).
