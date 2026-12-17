#!/bin/zsh -l
# Double-click to start audiodive and open it in ego lite.
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v node >/dev/null; then echo "需要 Node.js 22 或更高版本"; read; exit 1; fi
pgrep -x "ego lite" >/dev/null || open -g -a "ego lite"
OLD=$(lsof -tiTCP:47800 -sTCP:LISTEN 2>/dev/null)
[ -n "$OLD" ] && kill $OLD && sleep 1
exec node "$PWD/server/main.mjs" --open
