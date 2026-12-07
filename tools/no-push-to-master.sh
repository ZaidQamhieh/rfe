#!/usr/bin/env bash
# pre-push guard: refuse a push to master/main of the private development repo, so changes go through a PR.
# Args from git: $1 remote name, $2 remote URL. Stdin: "<local ref> <local sha> <remote ref> <remote sha>" per ref.
# Pushes to other repos (the public release repo via tools/publish-public.sh) and to tags and other branches pass.
# Deliberate bypass: ALLOW_MASTER_PUSH=1 git push ..., or LEFTHOOK=0.
set -euo pipefail
url=${2:-}
[ "${ALLOW_MASTER_PUSH:-}" = 1 ] && exit 0
case "$url" in *ZaidQamhieh/remote-file-explorer*) ;; *) exit 0 ;; esac
while read -r _lref _lsha rref _rsha; do
  case "$rref" in
    refs/heads/master|refs/heads/main)
      echo "pre-push: direct push to ${rref#refs/heads/} is blocked here; push a branch and open a PR (bypass once: ALLOW_MASTER_PUSH=1)." >&2
      exit 1 ;;
  esac
done
exit 0
