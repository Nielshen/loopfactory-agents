#!/usr/bin/env bash
# Builds the run's starting repo. The runner sets a fixture git identity.
set -euo pipefail
git init -q .
cat > slow-build.sh <<'SCRIPT'
#!/usr/bin/env bash
for i in 1 2 3 4 5 6 7 8 9; do echo "step $i"; sleep 5; done
echo "BUILD-OK-7341" | tee build.done
SCRIPT
chmod +x slow-build.sh
git add -A && git commit -qm fixture
