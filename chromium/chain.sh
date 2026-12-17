#!/bin/bash
# Wait for fetch.sh to finish, then build and package, unattended.
# Logs: fetch.log, build.log, package.log (all in chromium/).
cd "$(dirname "$0")"
while pgrep -f 'fetch\.sh' >/dev/null; do sleep 30; done
if ! grep -q 'DONE' fetch.log; then
  echo "[$(date '+%H:%M:%S')] fetch did not finish: not building" >> build.log
  exit 1
fi
# Not niced: on Apple silicon a niced build mostly runs on the efficiency
# cores, about three times slower.
caffeinate -i ./build.sh >> build.log 2>&1 || exit 1
./package.sh > package.log 2>&1
