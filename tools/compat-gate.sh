#!/usr/bin/env bash
# OpenAPI compatibility gate (docs/requirements-one-core.md FR-19): fails when protocol/openapi.yaml breaks the
# baseline within one apiVersion. Baseline: the openapi.yaml at the newest non-rc host-v* tag, and until one exists the
# one at the interim tag below. A baseline that cannot be read fails the gate; it never passes by default.
# Needs the full history with tags (checkout fetch-depth 0) and OASDIFF_BIN (see tools/compat-install-oasdiff.sh).
# COMPAT_REPO (default: this repository) and COMPAT_CURRENT (default protocol/openapi.yaml) exist for the tests.
set -euo pipefail

interim_tag=desktop-v1.0.3
allowlist=protocol/compat-allowlist.txt

fail() { echo "compat-gate: $*" >&2; exit 1; }

repo=${COMPAT_REPO:-$(git rev-parse --show-toplevel)}
cd "$repo"
current=${COMPAT_CURRENT:-protocol/openapi.yaml}
[ -n "${OASDIFF_BIN:-}" ] && [ -x "$OASDIFF_BIN" ] || fail "OASDIFF_BIN is not set to an executable: the diff tool is not installed"
[ -s "$current" ] || fail "$current is missing or empty"

ref=$(git tag -l 'host-v*' | grep -E '^host-v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n1 || true)
ref=${ref:-$interim_tag}
git rev-parse --quiet --verify "refs/tags/$ref^{commit}" >/dev/null || fail "baseline tag $ref not found (fetch the tags: checkout with fetch-depth 0)"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git show "$ref:protocol/openapi.yaml" >"$tmp/base.yaml" || fail "protocol/openapi.yaml cannot be read at $ref"
[ -s "$tmp/base.yaml" ] || fail "protocol/openapi.yaml at $ref is empty"

echo "compat-gate: baseline $ref"
args=(breaking "$tmp/base.yaml" "$current" -f json --fail-on ERR)
report="$tmp/changes.json"
rc=0
"$OASDIFF_BIN" "${args[@]}" >"$report" 2>"$tmp/diff.err" || rc=$?
jq -e 'type == "array" or type == "object"' "$report" >/dev/null 2>&1 || fail "oasdiff gave no readable report: $(head -c 300 "$tmp/diff.err")"
pats=$({ grep -Ev '^[[:space:]]*(#|$)' "$allowlist" 2>/dev/null || true; } | jq -R -s -c 'split("\n") | map(select(length > 0) | capture("^(?<id>[^ ]+) (?<re>.+)$"))')
total=$(jq '(if type == "array" then . else (.changes // []) end) | [.[] | select(.level == 3)] | length' "$report")
if [ "$rc" -ne 0 ] && [ "$total" -eq 0 ]; then
  fail "oasdiff exited $rc without a breaking report: $(head -c 300 "$tmp/diff.err")"
fi
left=$(jq -c --argjson pats "$pats" '(if type == "array" then . else (.changes // []) end) | [.[] | select(.level == 3) | . as $c | select(([$pats[] as $p | select($p.id == $c.id and ($c.text | test($p.re)))] | length) == 0)]' "$report")
leftn=$(jq 'length' <<<"$left")
if [ "$leftn" -gt 0 ]; then
  jq -r '.[] | .id + " " + (.operation // "") + " " + (.path // "") + ": " + .text' <<<"$left" | head -n 40 >&2 || true
  fail "$leftn breaking change(s) not allowed by $allowlist"
fi
echo "compat-gate: $total breaking change(s), all allowed by $allowlist"
