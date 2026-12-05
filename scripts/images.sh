#!/bin/sh
# Rebuilds the pictures made from the glass-of-milk scene (scripts/og-image.html):
#   public/og-image.png                 link previews (Slack, iMessage, ...)
#   public/icons/icon-192.png, -512.png installed-app icons (Android, desktop)
#   public/icons/icon-maskable-512.png  Android adaptive icon (cropped to a shape)
#   public/icons/apple-touch-icon.png   installed-app icon (iPhone, 180px)
# The full scene has enough padding for Android's "maskable" icon (cropped to a
# circle or squircle); the other icons use a tighter crop so the glass is bigger.
# Needs macOS (sips) and Google Chrome. Run with: npm run images
set -e
cd "$(dirname "$0")/.."
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
python3 -m http.server 5300 --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER' EXIT
sleep 1
"$CHROME" --headless=new --hide-scrollbars --window-size=800,800 --virtual-time-budget=3000 \
  --screenshot=public/og-image.png "http://127.0.0.1:5300/scripts/og-image.html" >/dev/null 2>&1
mkdir -p public/icons
# Maskable (Android crops to a shape): keep the full padding.
sips -z 512 512 public/og-image.png --out public/icons/icon-maskable-512.png >/dev/null
# Plain icons (iPhone only rounds the corners): crop in tighter so the glass reads larger.
TIGHT=$(mktemp -t curdle).png
sips -c 620 620 public/og-image.png --out "$TIGHT" >/dev/null
sips -z 512 512 "$TIGHT" --out public/icons/icon-512.png >/dev/null
sips -z 192 192 "$TIGHT" --out public/icons/icon-192.png >/dev/null
sips -z 180 180 "$TIGHT" --out public/icons/apple-touch-icon.png >/dev/null
rm -f "$TIGHT"
echo "Wrote public/og-image.png and public/icons/*.png"
