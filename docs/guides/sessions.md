---
type: guide
title: Where to start a session
description: Best practice for starting Claude Code with loopfactory in one repo, across repos, and while changing the harness.
---

# Where to start a session

Claude Code loads settings, `AGENTS.md`, skills, agents and plugins from the directory a session starts in. Start it in the right repo and everything else follows. The design behind this is in [the workspace section of the plan](../plan/workspace.md).

## Work in one app

Start Claude Code in the app repo:

```sh
cd ~/code/my-app && claude
```

The harness arrives as the plugin pinned in the app's `.claude/settings.json` and is loaded into Claude Code's cache once. A session holds only the skills' short descriptions; an agent loads a skill's text when it needs it. The agent never has to look at the harness repo, and the harness does not need to be cloned.

## Work across repos

Start in the repo where the main change happens and add the others:

```sh
cd ~/code/my-app && claude --add-dir ../shared-package
```

The main repo's rules and `AGENTS.md` apply; the added repos are readable and editable. Each change becomes its own branch and pull request in its own repo.

## Change the harness while using it

Start in the app and load the local harness folder instead of the pinned plugin:

```sh
cd ~/code/my-app && claude --plugin-dir ../loopfactory
```

`/reload-plugins` picks up edits. Add `--add-dir ../loopfactory` when the session should also edit the harness files. The harness change is its own branch and pull request in the harness repo.

## Avoid

- Starting a session in a shared parent folder: no repo's settings, skills or `AGENTS.md` load there.
- `additionalDirectories` in committed settings: it is a path on one machine; use `--add-dir` or `settings.local.json`.
