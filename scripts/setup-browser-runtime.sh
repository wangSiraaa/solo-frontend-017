#!/usr/bin/env bash
# Optional, root-free setup for the Playwright Chromium runtime in a minimal
# Debian/Ubuntu container. It downloads .deb packages and extracts them under
# .browser-runtime; benchmark.mjs and verify-e2e.mjs add those libraries to
# LD_LIBRARY_PATH and FONTCONFIG_FILE automatically.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME="$ROOT/.browser-runtime"
DEBS="$RUNTIME/debs"
LISTS="$RUNTIME/apt-lists"
CACHE="$RUNTIME/apt-cache"
STATE="$RUNTIME/apt-state"
FONT_DIR="$RUNTIME/usr/share/fonts"
FONT_CONFIG="$RUNTIME/fontconfig/fonts.conf"

mkdir -p "$DEBS" "$LISTS/partial" "$CACHE/archives/partial" "$STATE" \
  "$RUNTIME/lib" "$RUNTIME/usr/lib" "$FONT_DIR" "$RUNTIME/fontcache" \
  "$RUNTIME/fontconfig"

APT_OPTS=(
  -o "Dir::State::Lists=$LISTS"
  -o "Dir::Cache=$CACHE"
  -o "Dir::State=$STATE"
)

if [ -z "$(find "$LISTS" -maxdepth 1 -name '*Packages*' -o -name '*.lz4' 2>/dev/null | head -1)" ]; then
  apt-get "${APT_OPTS[@]}" update
fi

cd "$DEBS"
apt-get "${APT_OPTS[@]}" download \
  libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 libdbus-1-3 \
  libxcomposite1 libxdamage1 libxfixes3 libxi6 libxrandr2 libxrender1 \
  libxkbcommon0 libx11-xcb1 libxcb-shm0 libgbm1 libdrm2 \
  libwayland-client0 libwayland-server0 libasound2 libcups2 \
  libavahi-client3 libavahi-common3 fonts-wqy-microhei

for deb in ./*.deb; do
  dpkg-deb -x "$deb" "$RUNTIME"
done

cat > "$FONT_CONFIG" <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>$FONT_DIR</dir>
  <dir>/usr/share/fonts</dir>
  <cachedir>$RUNTIME/fontcache</cachedir>
  <config></config>
</fontconfig>
EOF

echo "Browser runtime prepared under $RUNTIME"
echo "Run: npm run benchmark && npm run verify:e2e"
