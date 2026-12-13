---
type: decision
title: A Claude Code plugin with a CLI, no MCP server
status: accepted
date: 2026-12-02
---

# 0001. A Claude Code plugin with a CLI, no MCP server

## Context

The harness grew inside two apps, and both carried copies of the same skills, agents and scripts.
Copies drift. The harness also needs tools that run without an agent, in CI.

## Decision

loopfactory is one repo that is a Claude Code plugin: skills, four thin agents and a command line
tool, `bin/loopfactory`. A product repo pins one harness tag and keeps only its own facts and
skills. The harness ships no MCP server; every tool is a CLI verb. Skill bodies describe actions,
not tool names, and one mapping file per agent tool translates them.

## Reasons

- A plugin is a read-only bundle that updates by moving a pin, so there is one copy.
- A CLI costs no context until it is called and runs in CI unchanged. An MCP server adds its tool
  schemas to every session.
- `check` must give the same result locally and in CI; only a plain command can.

## Consequences

- Products that want MCP servers add them in their own `.mcp.json`. The usage count covers those
  tools and proposes removing a server nobody calls.
- Other agent tools need an adapter later; nothing is prepared beyond the mapping file.
- Plugin, package, workflow and preset must resolve to the same tag; `check` verifies that.

Details: plan, sections [1](../plan/what-it-is.md), [3](../plan/layout.md) and [5](../plan/inheritance.md).
