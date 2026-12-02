#!/usr/bin/env bash
# Tests of tools/compat-gate.sh and tools/compat-install-oasdiff.sh: how the baseline is chosen and that a missing
# baseline, a missing tool or an empty pin fails. The diff itself (a removed field fails, an added one passes) needs
# the real oasdiff and is not covered here. The stub tool below only records its arguments.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
gate=$here/compat-gate.sh
install=$here/compat-install-oasdiff.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0
check() { # <name> <0|1 result>
  if [ "$2" = 0 ]; then echo "PASS $1"; else echo "FAIL $1"; failures=$((failures + 1)); fi
}
g() { git -C "$repo" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }

printf '[]\n' >"$work/empty.json"
stub=$work/oasdiff
printf '#!/bin/sh\ncp "$2" "%s/seen-base.yaml"\necho "$@" > "%s/seen-args"\ncat "${STUB_JSON:-%s/empty.json}"\nexit "${STUB_EXIT:-0}"\n' "$work" "$work" "$work" >"$stub"
chmod +x "$stub"

newrepo() { repo=$(mktemp -d -p "$work"); git -C "$repo" init -q; mkdir -p "$repo/protocol"; echo "current: 1" >"$repo/protocol/openapi.yaml"; g add -A; g commit -qm init; }
tagwith() { # <tag> <content>
  echo "$2" >"$repo/protocol/openapi.yaml"; g add -A; g commit -qm "$1" --allow-empty; g tag "$1"
  echo "current: 1" >"$repo/protocol/openapi.yaml"
}
run() { COMPAT_REPO=$repo OASDIFF_BIN=${TOOL-$stub} "$gate" >"$work/out" 2>&1; }

newrepo
run; check "no baseline tag fails" $([ $? -ne 0 ] && grep -q 'baseline tag' "$work/out" && echo 0 || echo 1)

newrepo
git -C "$repo" rm -q protocol/openapi.yaml; g commit -qm rm; g tag desktop-v1.0.3
mkdir -p "$repo/protocol"; echo "current: 1" >"$repo/protocol/openapi.yaml"
run; check "baseline tag without openapi.yaml fails" $([ $? -ne 0 ] && grep -q 'cannot be read' "$work/out" && echo 0 || echo 1)

newrepo; tagwith desktop-v1.0.3 "interim: 1"
run; rc=$?; check "interim baseline is used and the tool runs" $([ $rc -eq 0 ] && grep -q '^interim: 1' "$work/seen-base.yaml" && echo 0 || echo 1)
grep -q -- '--fail-on ERR' "$work/seen-args"; check "gate asks the tool to fail on errors" $?
grep -q -- '--err-ignore' "$work/seen-args"; check "no allowlist file passes no ignore list" $([ $? -ne 0 ] && echo 0 || echo 1)
printf '# only comments\n\n' >"$repo/protocol/compat-allowlist.txt"
run; grep -q -- '--err-ignore' "$work/seen-args"; check "a comment-only allowlist passes no ignore list" $([ $? -ne 0 ] && echo 0 || echo 1)
printf '# C1 only\nin API DELETE /fs some exact text\n' >"$repo/protocol/compat-allowlist.txt"
rm -f "$repo/protocol/compat-allowlist.txt"

newrepo; tagwith desktop-v1.0.3 "interim: 1"; tagwith host-v1.2.3 "old: 1"; tagwith host-v1.10.0 "newest: 1"; tagwith host-v2.0.0-rc.1 "rc: 1"
run; check "newest non-rc host tag wins over interim and rc" $([ $? -eq 0 ] && grep -q '^newest: 1' "$work/seen-base.yaml" && echo 0 || echo 1)

STUB_EXIT=1 run; check "a failing tool fails the gate" $([ $? -ne 0 ] && echo 0 || echo 1)

TOOL= run; check "no tool fails the gate" $([ $? -ne 0 ] && grep -q 'not installed' "$work/out" && echo 0 || echo 1)

printf 'version=\nsha256_linux_amd64=\n' >"$work/empty.pin"
OASDIFF_PIN=$work/empty.pin "$install" "$work/bin" >"$work/out" 2>&1; check "empty pin refuses to install" $([ $? -ne 0 ] && grep -q 'not pinned' "$work/out" && echo 0 || echo 1)
printf 'version=1.2.3\nsha256_linux_amd64=abc\n' >"$work/short.pin"
OASDIFF_PIN=$work/short.pin "$install" "$work/bin" >"$work/out" 2>&1; check "malformed checksum refuses to install" $([ $? -ne 0 ] && grep -q 'not pinned' "$work/out" && echo 0 || echo 1)

newrepo; tagwith desktop-v1.0.3 "interim: 1"
printf '[{"id":"request-parameter-max-set","level":3,"operation":"GET","path":"/thumb","text":"the max was set"}]\n' >"$work/bad.json"
STUB_JSON=$work/bad.json run; rc=$?; check "an unlisted breaking change fails the gate" $([ $rc -ne 0 ] && grep -q 'not allowed' "$work/out" && echo 0 || echo 1)
printf 'request-parameter-max-set the max was set\n' >"$repo/protocol/compat-allowlist.txt"
STUB_JSON=$work/bad.json run; rc=$?; check "a listed breaking change passes the gate" $([ $rc -eq 0 ] && grep -q 'all allowed' "$work/out" && echo 0 || echo 1)

echo "$failures failure(s)"
[ "$failures" -eq 0 ]
