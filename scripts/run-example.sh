#!/usr/bin/env bash
# Runs an example script through the REST API, with the fixtures its case names in
# examples/examples.json.
#
# Usage: scripts/run-example.sh [script.js] [case] [base-url]
#   scripts/run-example.sh                                  # the first script's first case
#   scripts/run-example.sh normalize.js
#   scripts/run-example.sh dna-identification.js 3          # case by index
#   scripts/run-example.sh dna-identification.js tie        # case by label substring
#   scripts/run-example.sh --list                           # show every script and case
#   scripts/run-example.sh my-script.js '' http://host:8080 # a script of your own
#
# A script not listed in the manifest runs against the first manifest entry's fixtures.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
EXAMPLES="$DIR/src/main/resources/static/examples"
MANIFEST="$EXAMPLES/examples.json"

if [[ "${1:-}" == "--list" ]]; then
  jq -r '.[] | .script as $s | "\($s)\n" + ([.cases | to_entries[]
          | "    [\(.key)] \(.value.label)"] | join("\n"))' "$MANIFEST"
  exit 0
fi

SCRIPT="${1:-$(jq -r '.[0].script' "$MANIFEST")}"
CASE="${2:-0}"
BASE_URL="${3:-http://localhost:8080}"

# The manifest entry for this script, or the first entry as a fallback.
ENTRY=$(jq --arg s "$(basename "$SCRIPT")" \
  'map(select(.script == $s))[0] // .[0]' "$MANIFEST")

# A case by index when the selector is a number, else by case-insensitive label substring.
if [[ "$CASE" =~ ^[0-9]+$ ]]; then
  CASE_JSON=$(jq --argjson i "$CASE" '.cases[$i] // error("no case \($i)")' <<<"$ENTRY")
else
  CASE_JSON=$(jq --arg q "$CASE" \
    '[.cases[] | select(.label | ascii_downcase | contains($q | ascii_downcase))][0]
     // error("no case matching \($q)")' <<<"$ENTRY")
fi

[[ -f "$SCRIPT" ]] || SCRIPT="$EXAMPLES/$SCRIPT"
read -r OCC CTX HITS TIMEOUT < <(jq -r '[.occurrence, .context, .hits, (.timeoutMs // 1000)]
                                        | @tsv' <<<"$CASE_JSON")

echo "# $(basename "$SCRIPT") — $(jq -r .label <<<"$CASE_JSON")" >&2

jq -n \
  --rawfile script "$SCRIPT" \
  --slurpfile occurrence "$EXAMPLES/$OCC" \
  --slurpfile context "$EXAMPLES/$CTX" \
  --slurpfile hits "$EXAMPLES/$HITS" \
  --argjson timeoutMs "$TIMEOUT" \
  '{script: $script, occurrence: $occurrence[0], context: $context[0], hits: $hits[0], timeoutMs: $timeoutMs}' \
| curl -sS -X POST "$BASE_URL/api/scripts/execute" \
    -H 'Content-Type: application/json' --data-binary @- \
| jq .
