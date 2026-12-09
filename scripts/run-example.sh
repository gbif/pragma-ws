#!/usr/bin/env bash
# Runs an example script against the sample occurrence, context and hits through the REST API.
# Usage: scripts/run-example.sh [script.js] [base-url]
#   scripts/run-example.sh                       # runs validate.js
#   scripts/run-example.sh normalize.js
#   scripts/run-example.sh my-script.js http://localhost:8080
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
EXAMPLES="$DIR/src/main/resources/static/examples"
SCRIPT="${1:-validate.js}"
BASE_URL="${2:-http://localhost:8080}"

[[ -f "$SCRIPT" ]] || SCRIPT="$EXAMPLES/$SCRIPT"

jq -n \
  --rawfile script "$SCRIPT" \
  --slurpfile occurrence "$EXAMPLES/occurrence.json" \
  --slurpfile context "$EXAMPLES/context.json" \
  --slurpfile hits "$EXAMPLES/hits.json" \
  '{script: $script, occurrence: $occurrence[0], context: $context[0], hits: $hits[0], timeoutMs: 1000}' \
| curl -sS -X POST "$BASE_URL/api/scripts/execute" \
    -H 'Content-Type: application/json' --data-binary @- \
| jq .
