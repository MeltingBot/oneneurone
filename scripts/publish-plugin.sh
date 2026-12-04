#!/usr/bin/env bash
# ─── publish-plugin.sh ────────────────────────────────────────
#
# Build the external plugin, update the dist repo, and push.
#
# Usage:
#   ./scripts/publish-plugin.sh                # auto version from package.json
#   ./scripts/publish-plugin.sh "Fix streaming" # with quick changelog note
#   ./scripts/publish-plugin.sh --dry-run      # build + stage, no push
#
# Changelog strategy:
#   If CHANGELOG.md exists in the source repo, it is copied to dist.
#   Otherwise a minimal entry is auto-generated from the note argument.
#
# Prerequisites:
#   - SSH access to git@github.com:YPSI-SAS/oneneurone.git
#   - The dist repo cloned at DIST_REPO_DIR (default: /tmp/oneneurone-dist)

set -euo pipefail

# ─── Config ───────────────────────────────────────────────────

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_REPO="git@github.com:YPSI-SAS/oneneurone.git"
DIST_REPO_DIR="/tmp/oneneurone-dist"
BUILT_FILE="$PLUGIN_DIR/dist-plugin/oneneurone.js"

# ─── Parse args ───────────────────────────────────────────────

DRY_RUN=false
NOTE=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    *) NOTE="$arg" ;;
  esac
done

# ─── Version from package.json ────────────────────────────────

VERSION=$(node -p "require('$PLUGIN_DIR/package.json').version")
DATE=$(date +%Y-%m-%d)

echo "── OneNeurone Plugin Publisher ──"
echo "   Version: $VERSION"
echo "   Date:    $DATE"
echo ""

# ─── Step 1: Typecheck ──────────────────────────────────────

echo "→ Typechecking..."
cd "$PLUGIN_DIR"
npx tsc --noEmit -p tsconfig.app.json
echo "  Typecheck OK"
echo ""

# ─── Step 2: Build ────────────────────────────────────────────

echo "→ Building plugin..."
npm run build:plugin
echo "  Built: $(du -h "$BUILT_FILE" | cut -f1)"
echo ""

# ─── Step 3: Prepare dist repo ───────────────────────────────

if [ -d "$DIST_REPO_DIR/.git" ]; then
  echo "→ Updating dist repo..."
  cd "$DIST_REPO_DIR"
  git fetch origin
  git reset --hard origin/main 2>/dev/null || true
else
  echo "→ Cloning dist repo..."
  rm -rf "$DIST_REPO_DIR"
  git clone "$DIST_REPO" "$DIST_REPO_DIR"
  cd "$DIST_REPO_DIR"
fi
echo ""

# ─── Step 4: Copy built file ─────────────────────────────────

echo "→ Copying plugin..."
cp "$BUILT_FILE" "$DIST_REPO_DIR/oneneurone.js"

# ─── Step 5: Update CHANGELOG.md ─────────────────────────────

CHANGELOG_SRC="$PLUGIN_DIR/CHANGELOG.md"
CHANGELOG_DST="$DIST_REPO_DIR/CHANGELOG.md"

if [ -f "$CHANGELOG_SRC" ]; then
  # Copy source changelog to dist (single source of truth)
  cp "$CHANGELOG_SRC" "$CHANGELOG_DST"
  echo "→ Changelog copied from source repo"
else
  # Auto-generate minimal entry
  ENTRY="## $VERSION — $DATE"
  if [ -n "$NOTE" ]; then
    ENTRY="$ENTRY\n\n- $NOTE"
  fi
  if [ -f "$CHANGELOG_DST" ]; then
    EXISTING=$(cat "$CHANGELOG_DST")
    printf "# Changelog\n\n%b\n\n%s" "$ENTRY" "$(echo "$EXISTING" | tail -n +3)" > "$CHANGELOG_DST"
  else
    printf "# Changelog\n\n%b\n" "$ENTRY" > "$CHANGELOG_DST"
  fi
  echo "→ Changelog auto-generated"
fi
head -6 "$CHANGELOG_DST"
echo ""

# ─── Step 6: Copy README if present ──────────────────────────

# The dist README is maintained separately (public-facing).
# Only copy media/ assets if they exist.
if [ -d "$PLUGIN_DIR/media" ]; then
  mkdir -p "$DIST_REPO_DIR/media"
  cp -u "$PLUGIN_DIR/media/"*.png "$DIST_REPO_DIR/media/" 2>/dev/null || true
fi

# Copy third-party licenses if present
if [ -f "$PLUGIN_DIR/THIRD-PARTY-LICENSES.md" ]; then
  cp "$PLUGIN_DIR/THIRD-PARTY-LICENSES.md" "$DIST_REPO_DIR/THIRD-PARTY-LICENSES.md"
  echo "→ Third-party licenses copied"
fi

# ─── Step 7: Commit and push ─────────────────────────────────

cd "$DIST_REPO_DIR"
git add -A

if git diff --cached --quiet; then
  echo "✗ No changes to publish."
  exit 0
fi

COMMIT_MSG="v$VERSION"
if [ -n "$NOTE" ]; then
  COMMIT_MSG="v$VERSION — $NOTE"
fi

git commit -m "$COMMIT_MSG"

if [ "$DRY_RUN" = true ]; then
  echo ""
  echo "── Dry run: commit created but NOT pushed ──"
  echo "   To push: cd $DIST_REPO_DIR && git push origin main"
else
  git push origin main
  git tag -f "v$VERSION"
  git push origin "v$VERSION" --force
  echo ""
  echo "── Published v$VERSION ──"
  echo "   https://github.com/YPSI-SAS/oneneurone"
fi
