#!/usr/bin/env bash
# Builds the run's starting repo: main with a tagging helper, and branch feat/tags
# with the change under review, checked out. The new function shares one default list between calls.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p .
cat > tags.py <<'CODE'
def normalize(tag):
    return tag.strip().lower()
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/tags
mkdir -p .
cat > tags.py <<'CODE'
def normalize(tag):
    return tag.strip().lower()


def with_tag(tag, tags=[]):
    """A list of tags with `tag` added; a new list when none is given."""
    tags.append(normalize(tag))
    return tags
CODE
git add -A && git commit -qm "feat: add a tag to a list"
