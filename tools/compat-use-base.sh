#!/usr/bin/env bash
# For a pull request, replaces the compat gate's own files in the working tree with the ones at the base commit, so a
# change cannot widen the gate it is judged by (a new allowlist line, a different tool pin, a weaker script).
# Usage (from the repository root): compat-use-base.sh <base commit>. The workflow reads this script from the base
# commit too. A file the base does not have: the scripts and the pin fail the run; the allowlist is deleted (no
# allowlist is the strictest gate).
set -euo pipefail

base=${1:?usage: compat-use-base.sh <base commit>}
git rev-parse --quiet --verify "$base^{commit}" >/dev/null || { echo "compat-use-base: $base is not a commit (fetch with fetch-depth 0)" >&2; exit 1; }

required=(tools/compat-gate.sh tools/compat-gate_test.sh tools/compat-install-oasdiff.sh tools/oasdiff.pin)
optional=(protocol/compat-allowlist.txt)

take() {
  local f=$1 mode
  mode=$(git ls-tree "$base" -- "$f" | cut -d' ' -f1)
  [ -n "$mode" ] || return 1
  git show "$base:$f" >"$f.base.$$"
  if [ "$mode" = 100755 ]; then chmod 755 "$f.base.$$"; else chmod 644 "$f.base.$$"; fi
  mv -f "$f.base.$$" "$f"
}

for f in "${required[@]}"; do
  take "$f" || { echo "compat-use-base: $f is not in $base" >&2; exit 1; }
  echo "compat-use-base: $f from $base"
done
for f in "${optional[@]}"; do
  if take "$f"; then
    echo "compat-use-base: $f from $base"
  else
    rm -f "$f"
    echo "compat-use-base: $f is not in $base: removed"
  fi
done
