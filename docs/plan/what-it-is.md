---
type: plan
title: "What it is"
---

# 1. What it is

**loopfactory** is one repo (Apache 2.0, TypeScript on Bun) that is a **Claude Code plugin**: skills, four
thin agents, a command line tool `bin/loopfactory`, shared lint, format and TypeScript configs, and
an eval suite. It ships no MCP server; its tools are the CLI
([ADR 0001](../decisions/0001-plugin-and-cli.md)). A product repo that uses it holds an `AGENTS.md`,
its own skills and a pin on one harness tag.

It is extracted from the harness that grew inside the first two apps, both private. Those two apps
are the first users and the test bed. Their migration details are not part of this repo.

The repo is private while it is built. It becomes public after v0.1.0 and a scrub review
([section 13](open-source.md)).

Amendment (2026-12-13, owner decision): the license changes from MIT to Apache 2.0 (copyright
holder Niels Hensler, `NOTICE`), and the public repo is the successor `Nielshen/loopfactory-agents`
with a fresh history; package `@nielshen/loopfactory` and plugin `loopfactory` keep their names.

Up: [plan](index.md).
