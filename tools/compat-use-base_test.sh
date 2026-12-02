#!/usr/bin/env bash
# Checks tools/compat-use-base.sh in a throw-away repository: the base's gate files replace the head's, the exec bit
# survives, an allowlist the base lacks is removed, and a required file the base lacks fails the run.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script=$here/compat-use-base.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

git -c init.defaultBranch=main init -q "$tmp/r"
cd "$tmp/r"
git config user.email t@example.invalid && git config user.name t
mkdir -p tools protocol
for f in tools/compat-gate.sh tools/compat-gate_test.sh tools/compat-install-oasdiff.sh; do echo "BASE $f" >"$f"; chmod 755 "$f"; done
echo "BASE pin" >tools/oasdiff.pin
echo "BASE allow" >protocol/compat-allowlist.txt
git add -A && git commit -qm base
base=$(git rev-parse HEAD)
for f in tools/compat-gate.sh tools/compat-gate_test.sh tools/compat-install-oasdiff.sh tools/oasdiff.pin protocol/compat-allowlist.txt; do echo "HEAD widened" >"$f"; done
chmod 644 tools/compat-gate.sh
git add -A && git commit -qm head

bash "$script" "$base" >/dev/null
for f in tools/compat-gate.sh tools/compat-gate_test.sh tools/compat-install-oasdiff.sh tools/oasdiff.pin protocol/compat-allowlist.txt; do
  grep -q '^BASE' "$f" || fail "$f was not taken from the base"
done
[ -x tools/compat-gate.sh ] || fail "the exec bit of the base's script was lost"
[ -x tools/oasdiff.pin ] && fail "a pin file became executable"
echo "PASS base files replace the head's"

# A base without the allowlist: the head's is removed.
git checkout -q . && git checkout -q "$(git rev-parse HEAD)"
git rm -q protocol/compat-allowlist.txt && git commit -qm "base without allowlist"
nobase=$(git rev-parse HEAD)
mkdir -p protocol && echo "HEAD allowlist" >protocol/compat-allowlist.txt
bash "$script" "$nobase" >/dev/null
[ ! -e protocol/compat-allowlist.txt ] || fail "an allowlist the base lacks must be removed"
echo "PASS allowlist absent in the base is removed"

# A base without a required file fails.
git rm -q tools/oasdiff.pin && git commit -qm "base without pin"
nopin=$(git rev-parse HEAD)
if bash "$script" "$nopin" >/dev/null 2>"$tmp/err"; then fail "a missing pin in the base must fail"; fi
grep -q 'oasdiff.pin is not in' "$tmp/err" || fail "unexpected message: $(cat "$tmp/err")"
echo "PASS a required file missing in the base fails"

if bash "$script" 0000000000000000000000000000000000000000 >/dev/null 2>&1; then fail "an unknown base must fail"; fi
echo "PASS an unknown base fails"
