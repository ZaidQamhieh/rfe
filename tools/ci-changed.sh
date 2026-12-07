#!/usr/bin/env bash
# Prints "false" only when a pull request changes no file matching the regex given as $1; otherwise "true".
# Pushes, tags, called runs on other refs and any doubt answer "true": a job is only ever skipped on a pull request,
# whose whole diff is compared, so a cancelled earlier run cannot leave a change unchecked.
# Needs EVENT (github.event_name), BASE (pull request base sha) and a checkout that holds BASE.
set -euo pipefail
pattern=${1:?usage: ci-changed.sh <extended regex>}
if [ "${EVENT:-}" != pull_request ] || [ -z "${BASE:-}" ] || ! files=$(git diff --name-only --no-renames -z "$BASE...HEAD" 2>/dev/null | tr '\0' '\n'); then
  echo true
else
  # Only grep's "no match" (1) skips; an error such as a bad pattern runs the job.
  rc=0
  grep -Eq -- "$pattern" <<<"$files" || rc=$?
  if [ "$rc" -eq 1 ]; then echo false; else echo true; fi
fi
