#!/usr/bin/env bash
# Runs a command up to ATTEMPTS times, each attempt cut off after TIMEOUT seconds, with a pause in
# between. For network steps (installs, downloads) that sometimes hang or reset on a CI runner.
#   bash .github/scripts/retry.sh <attempts> <timeout-seconds> <command...>
set -uo pipefail

attempts="$1"
limit="$2"
shift 2

for attempt in $(seq 1 "$attempts"); do
  # --kill-after: a command that ignores SIGTERM (apt, a stuck download) is killed 30 s later.
  # The exit status is read straight after the command (inside `if`, $? would be the if's own).
  timeout --kill-after=30 "$limit" "$@"
  status=$?
  [ "$status" -eq 0 ] && exit 0
  if [ "$status" -eq 124 ] || [ "$status" -eq 137 ]; then
    echo "::warning::attempt $attempt/$attempts timed out after ${limit}s: $*"
  else
    echo "::warning::attempt $attempt/$attempts failed (exit $status): $*"
  fi
  [ "$attempt" -lt "$attempts" ] && sleep $((attempt * 15))
done

echo "::error::gave up after $attempts attempts: $*"
exit 1
