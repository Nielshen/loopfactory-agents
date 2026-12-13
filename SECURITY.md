# Security

Report a vulnerability privately through
[GitHub security advisories](https://github.com/Nielshen/loopfactory-agents/security/advisories/new),
not in a public issue.

loopfactory is a Claude Code plugin with a command line tool. A plugin runs with the rights of the
user who installs it, so a malicious change to a skill, an agent or the CLI reaches every product
that moves its pin. Products pin a release tag or its commit SHA and update through a reviewed
pull request; see the plan, [section 14](docs/plan/security.md).
