# loopfactory

A test-driven harness for coding agents, shipped as a Claude Code plugin. Work in progress.

The build plan and the decisions behind it are in [docs](docs/index.md); a one-page overview is
on the [project site](https://nielshen.github.io/loopfactory-agents/).

## Quickstart

A product repo starts with three commands in Claude Code. Pin a release tag, so nothing changes
under a running product; a newer tag arrives through a reviewed PR. Until the repo is public,
this works only for accounts with access to it.

```
/plugin marketplace add Nielshen/loopfactory-agents#v0.1.0
/plugin install loopfactory@loopfactory
/loopfactory:setup
```

`setup` writes the same pin into the repo's `.claude/settings.json` (`"ref": "v0.1.0"`), so every
session in the repo loads the tagged plugin.

The tag exists after the first release. Until then, pin a full commit SHA instead, the same one in
every pin (the [install guide](docs/guides/install.md) shows the package pin).

The command line and the shared configs come as the package `@nielshen/loopfactory` from GitHub
Packages, at the same version: `"@nielshen/loopfactory": "0.1.0"` in `package.json`. Installing it
needs a token with `read:packages`, locally and in CI; the
[install guide](docs/guides/install.md) has the steps.

Each release tag is signed by the owner. Its release carries `plugin-tree.sha256` (the SHA-256 of
every file of the tag); check it in a checkout of the tag with:

```
sha256sum -c plugin-tree.sha256
```

Once the repo is public, the release also carries an artifact attestation of that list
(`gh attestation verify plugin-tree.sha256 --repo Nielshen/loopfactory-agents`); while it is private,
GitHub offers none.

The plugin needs [Bun](https://bun.sh) on the `PATH`: its CLI and its one hook (the report cap of
the agents `implementer`, `test-implementer` and `reviewer`) run with it.

## The startup plugin

The same marketplace carries a second plugin, `loopfactory-startup`, for running the company
around the code: `experiment`, `offer`, `positioning`, `weekly-review`, `growth`,
`support-reply`, and the read-only `analyst` agent that keeps business data out of coding
sessions. It is opt-in; the harness never turns it on. In a repo where you want it:

```
/plugin install loopfactory-startup@loopfactory
```

or enable it for everyone in the repo's `.claude/settings.json`:

```json
{ "enabledPlugins": { "loopfactory-startup@loopfactory": true } }
```

Every skill is guidance in the flow, never a gate. What it will not do is in
[ADR 0011](docs/decisions/0011-opt-in-startup-plugin.md).

To try the plugin from a local clone while it is built:

```
claude --plugin-dir ./loopfactory-agents
```

## License

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
