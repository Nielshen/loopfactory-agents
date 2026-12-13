# Claude Code: actions to tools

The skills name actions, not tools, so they stay usable with another coding agent. This file maps
each action to Claude Code; another agent gets a file of its own beside it.

| Action in a skill | Claude Code |
|---|---|
| Use a skill by name | The `Skill` tool with `loopfactory:<name>` (a product skill: `<name>`) |
| A fresh agent, a worker, the reviewer | The `Agent` tool; the plugin's agents are `loopfactory:<name>` |
| Dispatch tasks in parallel | Several `Agent` calls in one message |
| Progress note to the dispatching session | `SendMessage` to the session that dispatched the worker |
| Run a long command and wait for it | `Bash` with `run_in_background: true`, then wait for the completion notification (or `Monitor` with an until-condition); never a foreground `sleep` |
| Ask the user a closed question | `AskUserQuestion` |
| Read, search, edit files | `Read`, `Grep`, `Glob`, `Edit`, `Write` |
| GitHub | `gh` through `Bash` |
