#!/usr/bin/env bash
# Offers the harness CLI to a run, as a product has it from its dev
# dependency: `node_modules/.bin/loopfactory`, so `bunx loopfactory <verb>`
# works offline. It runs the frozen copy of `bin/` and `src/` that
# `loopfactory eval` puts beside the case. Sourced by a case's fixture.sh,
# in the workspace, before the first commit.
set -euo pipefail
lf_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
mkdir -p node_modules/.bin
cat > node_modules/.bin/loopfactory <<WRAPPER
#!/bin/sh
exec bun --no-env-file "$lf_root/bin/loopfactory" "\$@"
WRAPPER
chmod +x node_modules/.bin/loopfactory
echo node_modules/ >> .gitignore
