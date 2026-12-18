#!/bin/bash
# Turn the Chromium build into AudioDive.app: the built-in OS, the icon, an
# ad-hoc signature. Output: audiodive/build/AudioDive.app
#   chromium/package.sh            # after chromium/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
SRC_APP="$ROOT/chromium/src/out/Release/AudioDive.app"
APP="$ROOT/build/AudioDive.app"
[ -d "$SRC_APP" ] || { echo "no build at $SRC_APP: run chromium/build.sh first"; exit 1; }

mkdir -p build
rm -rf "$APP"
# ditto keeps the framework's symlinks and extended attributes.
ditto "$SRC_APP" "$APP"
RES="$APP/Contents/Resources"

# The OS itself: the browser loads it as a built-in component.
rsync -a --delete --exclude '.DS_Store' "$ROOT/browser/extension/" "$RES/audiodive_os/"
# The browser keeps running the service worker it cached until the version
# changes: stamp every package with its own version (x.y.<day>.<minute>).
python3 - "$RES/audiodive_os/manifest.json" <<'PY'
import json, sys, time
p = sys.argv[1]; m = json.load(open(p, encoding='utf-8'))
t = time.localtime()
m['version'] = '.'.join(m['version'].split('.')[:2] + [str((t.tm_year - 2026) * 366 + t.tm_yday), str(t.tm_hour * 60 + t.tm_min)])
json.dump(m, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('OS version', m['version'])
PY

# Icon: build app.icns from the AudioDive app icon, and drop the asset-catalog
# icon name so Finder and the Dock use it.
ICONSET="$ROOT/.cache/AudioDive.iconset"
rm -rf "$ICONSET"; mkdir -p "$ICONSET"
cp "$ROOT"/AudioDive/Assets.xcassets/AppIcon.appiconset/icon_*.png "$ICONSET/"
iconutil -c icns "$ICONSET" -o "$RES/app.icns"
/usr/libexec/PlistBuddy -c 'Delete :CFBundleIconName' "$APP/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c 'Set :CFBundleIconFile app.icns' "$APP/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c 'Add :CFBundleIconFile string app.icns' "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :NSMicrophoneUsageDescription AudioDive 用麦克风听你说话。' "$APP/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c 'Add :NSMicrophoneUsageDescription string AudioDive 用麦克风听你说话。' "$APP/Contents/Info.plist"

# Resources changed, so seal the bundle again (ad-hoc: runs on this Mac).
codesign --force --deep --sign - "$APP" 2>&1 | tail -2
touch "$APP"
echo "packaged: $APP ($(du -sh "$APP" | cut -f1))"

# A copy where it's easy to find: ~/Desktop/AudioDive 产物/应用
OUT_DIR="$HOME/Desktop/AudioDive 产物/应用"
if [ -d "$(dirname "$OUT_DIR")" ]; then
  mkdir -p "$OUT_DIR"
  if pgrep -f "$OUT_DIR/AudioDive.app/Contents/MacOS/AudioDive" >/dev/null; then
    echo "AudioDive is running from $OUT_DIR: quit it, then run chromium/package.sh again to update that copy"
    exit 1
  fi
  rm -rf "$OUT_DIR/AudioDive.app"
  ditto "$APP" "$OUT_DIR/AudioDive.app"
  echo "copied to: $OUT_DIR/AudioDive.app"
fi
