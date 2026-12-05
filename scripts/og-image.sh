#!/bin/sh
# Rebuilds public/og-image.png (the link-preview picture) from scripts/og-image.html,
# using headless Google Chrome. macOS paths; run from anywhere.
set -e
cd "$(dirname "$0")/.."
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
python3 -m http.server 5300 --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER' EXIT
sleep 1
"$CHROME" --headless=new --hide-scrollbars --window-size=800,800 --virtual-time-budget=3000 \
  --screenshot=public/og-image.png "http://127.0.0.1:5300/scripts/og-image.html" >/dev/null 2>&1
echo "Wrote public/og-image.png"
