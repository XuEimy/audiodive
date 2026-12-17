#!/bin/bash
# Fetch Chromium 159.0.8154.59 (same as Chrome stable) without git history.
# Run from audiodive/chromium:  nohup caffeinate -i ./fetch.sh > fetch.log 2>&1 &
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
TAG="159.0.8154.59"

export HTTPS_PROXY="${HTTPS_PROXY:-http://127.0.0.1:7890}"
export HTTP_PROXY="${HTTP_PROXY:-$HTTPS_PROXY}"
export https_proxy="$HTTPS_PROXY" http_proxy="$HTTP_PROXY"
# git-lfs lives in ./bin (no global install). Keep LFS files as pointers:
# the build doesn't need LiteRT's models and test data.
export PATH="$ROOT/bin:$ROOT/depot_tools:$PATH"
export GIT_LFS_SKIP_SMUDGE=1

log() { echo "[$(date '+%H:%M:%S')] $* (free: $(df -h / | awk 'NR==2{print $4}'))"; }

# Stop before the system disk fills up.
( while sleep 60; do
    free_gb=$(df -g / | awk 'NR==2{print $4}')
    if [ "$free_gb" -lt 8 ]; then
      log "LOW DISK (${free_gb}G free): stopping"
      pkill -f 'gclient|git (fetch|checkout)|cipd' || true
      kill $$ || true
      exit
    fi
  done ) &
WATCH=$!
trap 'kill $WATCH 2>/dev/null || true' EXIT

rm -rf _bad_scm   # leftovers of a failed checkout

if [ ! -d depot_tools ]; then
  log "clone depot_tools"
  git clone --depth 1 https://chromium.googlesource.com/chromium/tools/depot_tools.git
fi

if [ ! -f .gclient ]; then
  cat > .gclient <<'EOF'
solutions = [
  {
    "name": "src",
    "url": "https://chromium.googlesource.com/chromium/src.git",
    "managed": False,
    "custom_deps": {},
    "custom_vars": {
      "checkout_nacl": False,
      "checkout_pgo_profiles": False,
    },
  },
]
target_os = ["mac"]
target_os_only = True
EOF
fi

log "gclient sync $TAG (no history, no hooks)"
# Once src is at the tag, leave it alone: passing --revision again makes
# gclient run a plain `git fetch origin` in src, which pulls every branch.
if [ "$(git -C src rev-parse HEAD 2>/dev/null)" = "$(git -C src rev-parse "refs/tags/$TAG^{commit}" 2>/dev/null || echo none)" ] \
   || [ "$(git -C src rev-parse HEAD 2>/dev/null)" = "feb46ee808abee961e9321277b70b55697d3f8ad" ]; then
  gclient sync --no-history --nohooks --shallow --jobs 8
else
  gclient sync --no-history --nohooks --shallow -D \
    --revision "src@refs/tags/$TAG" --jobs 8
fi

log "gclient runhooks"
gclient runhooks

log "DONE: $(du -sh src | cut -f1)"
