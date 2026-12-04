#!/usr/bin/env bash
# ─── deploy-dev.sh ───────────────────────────────────────────
#
# Local dev deploy: build the plugin, ensure the symlink into
# zeroneurone/public/plugins/ is in place, then patch the manifest
# integrity hash for this plugin only.
#
# Usage:
#   npm run deploy:dev          # minified build (faster to load)
#   npm run deploy:dev -- --dev # unminified build (readable stack traces)

set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ZN_PLUGINS_DIR="$PLUGIN_DIR/../zeroneurone/public/plugins"
BUILT_FILE="$PLUGIN_DIR/dist-plugin/oneneurone.js"
TARGET_LINK="$ZN_PLUGINS_DIR/oneneurone.js"
MANIFEST="$ZN_PLUGINS_DIR/manifest.json"
PLUGIN_ID="oneneurone"

# ─── 1. Build ────────────────────────────────────────────────

if [ "${1:-}" = "--dev" ]; then
  echo "→ Building (unminified)…"
  (cd "$PLUGIN_DIR" && npm run build:plugin:dev)
else
  echo "→ Building…"
  (cd "$PLUGIN_DIR" && npm run build:plugin)
fi

if [ ! -f "$BUILT_FILE" ]; then
  echo "✗ Built file not found: $BUILT_FILE" >&2
  exit 1
fi

# ─── 2. Copy built file into public/plugins ──────────────────
# We copy instead of symlinking so that Docker builds (COPY . .) and
# other CI pipelines that ingest public/ as a static directory don't
# trip over a symlink whose target lives outside the build context.

mkdir -p "$ZN_PLUGINS_DIR"

# If an old symlink is still there, remove it before copying.
if [ -L "$TARGET_LINK" ]; then
  rm -f "$TARGET_LINK"
fi

cp "$BUILT_FILE" "$TARGET_LINK"
echo "→ Copied built plugin to: $TARGET_LINK"

# ─── 3. Patch manifest integrity (this plugin only) ──────────

if [ ! -f "$MANIFEST" ]; then
  echo "✗ Manifest not found: $MANIFEST" >&2
  exit 1
fi

HASH="$(sha256sum "$BUILT_FILE" | cut -d' ' -f1)"
echo "→ SHA-256: $HASH"

TMP="$(mktemp)"
jq --arg id "$PLUGIN_ID" --arg h "$HASH" \
  '.plugins |= map(if .id == $id then .integrity = $h else . end)' \
  "$MANIFEST" > "$TMP"
mv "$TMP" "$MANIFEST"
echo "→ Manifest updated for id=$PLUGIN_ID"

echo ""
echo "── Done. Reload ZN (Ctrl+Shift+R) to pick up the new build. ──"
