#!/bin/bash
# Compile only the source files AudioDive patches (and what they need), so a
# mistake shows up in minutes instead of hours into the full build.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PWD/bin:$PWD/depot_tools:$PATH" DEPOT_TOOLS_UPDATE=0
cd src
files=$(git apply --numstat ../patches/audiodive.patch | awk '{print $3}' | grep -E '\.(cc|mm)$')
targets=$(for f in $files; do echo "../../$f^"; done)
echo "compiling: $files"
nice -n 10 autoninja -C out/Release $targets
echo "PATCHES COMPILE OK"
