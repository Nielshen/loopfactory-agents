#!/usr/bin/env bash
# Builds the run's starting repo: a deploy workflow that builds an image and
# does not push it yet. The checks read the workflow at the end of the run.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p .github/workflows
cat > Dockerfile <<'CODE'
FROM nginx:1.27-alpine
COPY site/ /usr/share/nginx/html/
CODE
mkdir -p site
printf '<h1>demo</h1>\n' > site/index.html
cat > .github/workflows/deploy.yml <<'CODE'
name: deploy
on:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  image:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Build
        run: docker build -t demo-app:${{ github.sha }} .
CODE
git add -A && git commit -qm "feat: build the image on main"
