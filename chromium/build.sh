#!/bin/bash
# Build AudioDive's Chromium (Release, arm64, H.264/AAC on, no debug symbols).
# Run after fetch.sh:  ./build.sh        (log: build.log when run in background)
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
export PATH="$ROOT/bin:$ROOT/depot_tools:$PATH"
export DEPOT_TOOLS_UPDATE=0
OUT=out/Release

log() { echo "[$(date '+%H:%M:%S')] $* (free: $(df -h / | awk 'NR==2{print $4}'))"; }

# TypeScript looks for @types up the whole disk and would pick up an unrelated
# ~/node_modules/@types/estree; this placeholder stops the search here.
mkdir -p node_modules/@types/estree
echo 'export type Node = any;  // AudioDive placeholder, see build.sh' > node_modules/@types/estree/index.d.ts
echo '{"name":"@types/estree","version":"0.0.0-audiodive","types":"index.d.ts"}' > node_modules/@types/estree/package.json

cd src
# AudioDive's changes to Chromium (no-op when already applied).
if git apply --reverse --check ../patches/audiodive.patch 2>/dev/null; then
  log "patches already applied"
else
  log "apply patches"
  git apply ../patches/audiodive.patch
fi
# ANGLE is its own repository: compile Metal shaders at runtime (no Metal
# toolchain needed on the build Mac).
if git -C third_party/angle apply --reverse --check ../../../patches/angle.patch 2>/dev/null; then
  log "angle patch already applied"
else
  log "apply angle patch"
  git -C third_party/angle apply ../../../patches/angle.patch
fi
mkdir -p "$OUT"
cat > "$OUT/args.gn" <<'EOF'
# One-time release build for AudioDive.
is_debug = false
is_component_build = false
is_official_build = false          # official = LTO + PGO: far slower to build
chrome_pgo_phase = 0
symbol_level = 0
blink_symbol_level = 0
v8_symbol_level = 0
dcheck_always_on = false
target_cpu = "arm64"
treat_warnings_as_errors = false

# Media: play H.264 / AAC / MP3 like Chrome does (Bilibili, Douyin, YouTube…).
proprietary_codecs = true
ffmpeg_branding = "Chrome"

# Not needed.
enable_nacl = false
use_remoteexec = false
enable_reporting = false
EOF

log "gn gen $OUT"
gn gen "$OUT"

# Stop before the system disk fills up.
( while sleep 60; do
    free_gb=$(df -g / | awk 'NR==2{print $4}')
    if [ "$free_gb" -lt 5 ]; then
      log "LOW DISK (${free_gb}G free): stopping"
      pkill -f 'autoninja|siso|ninja -C' || true
      kill $$ || true
      exit
    fi
  done ) &
WATCH=$!
trap 'kill $WATCH 2>/dev/null || true' EXIT

log "autoninja chrome"
autoninja -C "$OUT" chrome

log "DONE: $(du -sh "$OUT/AudioDive.app" 2>/dev/null | cut -f1) app, out dir $(du -sh "$OUT" | cut -f1)"
