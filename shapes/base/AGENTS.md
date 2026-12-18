# {{app}}

{{summary}}

## Facts

- Domain: {{domain}}. Data boundary: {{dataBoundary}}.
- Bun and TypeScript, made from the loopfactory shape `{{shape}}` at v{{version}}.
- One check: `bun run check` (`loopfactory check`); CI runs the same command.
{{agentLintDuty}}
- Acceptance: sentences in `docs/specs/`, suites in `acceptance/`, run with
  `bunx loopfactory acceptance`.

## Pointers

- Process skills and agents: the loopfactory plugin, pinned in `.claude/settings.json`.
- Product skills: `.agents/skills/`.
- Docs: `docs/index.md`; decisions in `docs/decisions/`.
