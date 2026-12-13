#!/usr/bin/env bash
# Verify this workspace: typecheck, lint, format check, tests. With a directory,
# the tests are scoped to that directory; everything else still runs across the
# workspace because the tooling and dependency pins are shared.
#
# Usage: verify.sh [directory]
#   e.g. verify.sh packages/pi-to-go
#        verify.sh pi-durable/researcher
set -euo pipefail

cd "$(dirname "$0")/../.."

glob="**/*.spec.ts"
if [ $# -gt 0 ]; then
  glob="$1/**/*.spec.ts"
fi

if ! npm run format:check; then
  npm run format
  echo "format:check failed - files auto-formatted, re-verifying"
fi

npm run typecheck
npm run lint
npm run format:check
node --experimental-config-file=node.config.json --test --experimental-strip-types "$glob"
