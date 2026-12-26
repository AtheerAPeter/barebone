#!/usr/bin/env bash
# Ultra-fast, DAG-parallel release & deployment pipeline for Barebone.
#
#   npm run ship -- [options]
#   npm run ship:local               # Local Mac update only
#   npm run ship:release -- --bump   # Local Mac + GitHub release (no Linux)
#
# Options:
#   --bump           Bump patch version, commit "Release <ver>", and tag v<ver>
#   --minor          Bump minor version, commit "Release <ver>", and tag v<ver>
#   --major          Bump major version, commit "Release <ver>", and tag v<ver>
#   --notes <text>   Release notes for GitHub release (default: auto-generated)
#   --no-release     Skip git push, DMG creation, and GitHub release
#   --no-local       Skip updating local /Applications/Barebone.app
#   --no-linux       Skip updating the Linux laptop
#   --full           Force a full macOS electron-builder base rebuild
#   --full-linux     Force a full electron-builder rebuild on the Linux laptop
#   --skip-checks    Skip parallel lint and typecheck
#   --force-build    Bypass bundle fingerprint cache
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LINUX_HOST="${BAREBONE_LINUX_HOST:-atheer@192.168.2.54}"
LINUX_SSH_KEY="${BAREBONE_SSH_KEY:-$HOME/.ssh/id_ed25519}"

BUMP=""
DO_RELEASE=1
DO_LOCAL=1
DO_LINUX=1
FULL_MAC=0
FULL_LINUX=0
SKIP_CHECKS=0
FORCE_BUILD=0
NOTES=""

while [ $# -gt 0 ]; do
  case "$1" in
    --bump) BUMP="patch" ;;
    --minor) BUMP="minor" ;;
    --major) BUMP="major" ;;
    --notes) NOTES="${2:-}"; shift ;;
    --no-release) DO_RELEASE=0 ;;
    --no-local) DO_LOCAL=0 ;;
    --no-linux) DO_LINUX=0 ;;
    --full) FULL_MAC=1 ;;
    --full-linux) FULL_LINUX=1 ;;
    --skip-checks) SKIP_CHECKS=1 ;;
    --force-build) FORCE_BUILD=1 ;;
    -h|--help)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
  shift
done

# If Apple's /usr/bin shims (git, clang) block on an unaccepted Xcode license update,
# prepend CommandLineTools so git, gh (which invokes git), and clang all work seamlessly.
if ! git --version >/dev/null 2>&1 && [ -x /Library/Developer/CommandLineTools/usr/bin/git ]; then
  export PATH="/Library/Developer/CommandLineTools/usr/bin:$PATH"
fi
GIT_BIN="git"

START_MS=$(node -e 'process.stdout.write(String(Date.now()))')
elapsed() {
  node -e "process.stdout.write(((Date.now() - ${START_MS}) / 1000).toFixed(1) + 's')"
}
step() { printf "\n[%s] › %s\n" "$(elapsed)" "$1"; }
ok()   { printf "[%s] ✓ %s\n" "$(elapsed)" "$1"; }

LOG_DIR=$(mktemp -d)
cleanup() {
  rm -rf "$LOG_DIR"
}
trap cleanup EXIT

# 1. Parallel checks + bundle build (overlapped so build is already done when checks finish)
BUILD_ARGS=()
[ "$FORCE_BUILD" -eq 1 ] && BUILD_ARGS+=(--force)

if [ "$SKIP_CHECKS" -eq 0 ]; then
  step "Running incremental typecheck, lint, and parallel esbuild concurrently"
  npm run typecheck:node >"$LOG_DIR/tsc-node.log" 2>&1 &
  p_node=$!
  npm run typecheck:web >"$LOG_DIR/tsc-web.log" 2>&1 &
  p_web=$!
  npm run lint >"$LOG_DIR/lint.log" 2>&1 &
  p_lint=$!
  node scripts/build-fast.mjs ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"} >"$LOG_DIR/build.log" 2>&1 &
  p_build=$!

  check_fail=0
  for pair in "typecheck:node|$p_node|tsc-node.log" "typecheck:web|$p_web|tsc-web.log" "lint|$p_lint|lint.log" "build|$p_build|build.log"; do
    IFS='|' read -r label pid logfile <<<"$pair"
    if ! wait "$pid"; then
      printf "[%s] ✗ %s failed:\n" "$(elapsed)" "$label" >&2
      cat "$LOG_DIR/$logfile" >&2
      check_fail=1
    fi
  done
  [ "$check_fail" -eq 0 ] || exit 1
  ok "Checks & build passed ($(tail -n 1 "$LOG_DIR/build.log"))"
else
  step "Building bundles (parallel esbuild)"
  node scripts/build-fast.mjs ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"}
  ok "Bundles built"
fi

# 2. Optional version bump + tag (runs AFTER checks pass so failures never leave broken tags)
if [ -n "$BUMP" ]; then
  step "Bumping ${BUMP} version"
  npm version "$BUMP" --no-git-tag-version >/dev/null
  VERSION=$(node -p "require('./package.json').version")
  "$GIT_BIN" add package.json package-lock.json
  "$GIT_BIN" commit -m "Release ${VERSION}"
  "$GIT_BIN" tag "v${VERSION}"
  ok "Tagged v${VERSION}"
else
  VERSION=$(node -p "require('./package.json').version")
fi

printf "\nShipping Barebone v%s\n" "$VERSION"

APP_SRC="dist/mac-arm64/Barebone.app"
DMG="dist/barebone-${VERSION}.dmg"

deploy_local() {
  local target="/Applications"
  [ -w "$target" ] || { target="$HOME/Applications"; mkdir -p "$target"; }
  local staging
  staging=$(mktemp -d "$target/.Barebone-update.XXXXXX")

  # APFS copy-on-write clone is near-instant (~0.25s) on the same volume; fall back to ditto.
  if ! cp -cR "$APP_SRC" "$staging/Barebone.app" 2>/dev/null; then
    ditto "$APP_SRC" "$staging/Barebone.app"
  fi
  xattr -dr com.apple.quarantine "$staging/Barebone.app" 2>/dev/null || true

  if pgrep -af "Barebone.app/Contents/MacOS" >/dev/null 2>&1; then
    osascript -e 'quit app "Barebone"' >/dev/null 2>&1 || true
    for _ in $(seq 100); do
      pgrep -af "Barebone.app/Contents/MacOS" >/dev/null 2>&1 || break
      sleep 0.1
    done
  fi

  [ ! -e "$target/Barebone.app" ] || mv "$target/Barebone.app" "$staging/old.app"
  if ! mv "$staging/Barebone.app" "$target/Barebone.app"; then
    [ ! -e "$staging/old.app" ] || mv "$staging/old.app" "$target/Barebone.app"
    rm -rf "$staging"
    echo "Failed to install Barebone.app into $target" >&2
    return 1
  fi
  open "$target/Barebone.app"
  # Reclaim old bundle in the background so local restart returns immediately.
  (rm -rf "$staging") >/dev/null 2>&1 &
  echo "Local Mac updated to v${VERSION} (${target}/Barebone.app)"
}

compute_deps_hash() {
  {
    node -e "
      const lock = require('./package-lock.json');
      const pkgs = Object.fromEntries(
        Object.entries(lock.packages || {}).filter(([k, v]) => k !== '' && !v.dev)
      );
      process.stdout.write(JSON.stringify(pkgs));
    " | shasum -a 256
    if [ -d resources ]; then
      find resources -type f | LC_ALL=C sort | xargs shasum -a 256
    fi
  } | shasum -a 256 | awk '{print $1}'
}

deploy_linux() {
  local ctl="$LOG_DIR/ssh-linux.sock"
  local ssh_opts=(
    -i "$LINUX_SSH_KEY"
    -o BatchMode=yes
    -o ConnectTimeout=8
    -o ControlMaster=auto
    -o "ControlPath=$ctl"
    -o ControlPersist=30
  )
  trap 'ssh -S "$ctl" -O exit "$LINUX_HOST" >/dev/null 2>&1 || true' RETURN

  local deps_hash
  deps_hash=$(compute_deps_hash)

  local remote_state
  remote_state=$(ssh "${ssh_opts[@]}" "$LINUX_HOST" '
    hash=$(cat /opt/barebone/.deps-hash 2>/dev/null || echo "")
    asar_ok=0
    [ -f /opt/barebone/resources/app.asar ] && [ -f "$HOME/barebone-src/node_modules/@electron/asar/bin/asar.js" ] && asar_ok=1
    echo "$hash $asar_ok"
  ')
  local remote_hash asar_ok
  read -r remote_hash asar_ok <<<"$remote_state"

  if [ "$FULL_LINUX" -eq 0 ] && [ "$asar_ok" -eq 1 ] && [ "$remote_hash" = "$deps_hash" ]; then
    echo "Linux deps unchanged — using fast app.asar hot-swap"
    GZIP=-1 tar -czf - out package.json install.sh | ssh "${ssh_opts[@]}" "$LINUX_HOST" "
      set -euo pipefail
      ASAR=\$HOME/barebone-src/node_modules/@electron/asar/bin/asar.js
      STAGE=\$HOME/.barebone/asar-stage
      TMP=\$(mktemp -d /tmp/barebone-fast.XXXXXX)
      trap 'rm -rf \"\$TMP\"' EXIT

      mkdir -p \"\$TMP/in\"
      tar -xzf - -C \"\$TMP/in\"

      if [ ! -d \"\$STAGE\" ] || [ \"\$(cat \"\$STAGE/.deps-hash\" 2>/dev/null || true)\" != '$deps_hash' ]; then
        rm -rf \"\$STAGE\"
        node \"\$ASAR\" extract /opt/barebone/resources/app.asar \"\$STAGE\"
        echo '$deps_hash' > \"\$STAGE/.deps-hash\"
      fi

      rm -rf \"\$STAGE/out\"
      mv \"\$TMP/in/out\" \"\$STAGE/out\"
      cp \"\$TMP/in/package.json\" \"\$STAGE/package.json\"
      [ -d \"\$HOME/barebone-src\" ] && cp \"\$TMP/in/package.json\" \"\$HOME/barebone-src/package.json\" || true

      node \"\$ASAR\" pack \"\$STAGE\" \"\$TMP/app.asar\" \
        --unpack-dir '{resources,node_modules/onnxruntime-node/bin,node_modules/node-pty/prebuilds}'

      systemctl --user stop barebone.service
      sudo install -m 644 \"\$TMP/app.asar\" /opt/barebone/resources/app.asar.new
      sudo mv /opt/barebone/resources/app.asar.new /opt/barebone/resources/app.asar
      sudo install -m 755 \"\$TMP/in/install.sh\" /opt/barebone/resources/install.sh
      systemctl --user start barebone.service
      sleep 1
      systemctl --user is-active --quiet barebone.service
    "
    echo "Linux laptop hot-swapped to v${VERSION}"
  else
    echo "Linux deps changed or uninitialized — running full build on Linux laptop"
    "$GIT_BIN" archive --format=tar.gz HEAD | ssh "${ssh_opts[@]}" "$LINUX_HOST" 'cat > /tmp/barebone-src.tar.gz'
    ssh "${ssh_opts[@]}" "$LINUX_HOST" "
      set -euo pipefail
      ~/.barebone/update.sh
      tail -n 5 ~/.barebone/update.log
      grep -q 'UPDATE-EXIT 0' <(tail -n 3 ~/.barebone/update.log)
      systemctl --user stop barebone.service
      sudo rm -rf /opt/barebone.old
      sudo mv /opt/barebone /opt/barebone.old
      sudo mv /opt/barebone.new /opt/barebone
      sudo rm -rf /opt/barebone.old
      echo '$deps_hash' | sudo tee /opt/barebone/.deps-hash >/dev/null
      rm -rf ~/.barebone/asar-stage /tmp/barebone-src.tar.gz
      systemctl --user start barebone.service
      sleep 1
      systemctl --user is-active --quiet barebone.service
    "
    echo "Linux laptop rebuilt and updated to v${VERSION}"
  fi
}

pids=()
names=()

# 3. Start independent tracks IMMEDIATELY (Linux + git push do not need Mac .app or DMG!)
if [ "$DO_LINUX" -eq 1 ]; then
  step "Starting Linux deploy in background"
  deploy_linux >"$LOG_DIR/linux.log" 2>&1 &
  pids+=($!)
  names+=("linux")
fi

p_git_push=""
if [ "$DO_RELEASE" -eq 1 ]; then
  step "Pushing main and v${VERSION} in background (overlapped with packaging)"
  "$GIT_BIN" push origin main "v${VERSION}" >"$LOG_DIR/git-push.log" 2>&1 &
  p_git_push=$!
fi

# 4. Incremental signed macOS .app (~1s warm!)
if [ "$DO_LOCAL" -eq 1 ] || [ "$DO_RELEASE" -eq 1 ]; then
  PACK_ARGS=()
  [ "$FULL_MAC" -eq 1 ] && PACK_ARGS+=(--full)
  step "Packaging signed Barebone.app (v${VERSION})"
  node scripts/package-mac.mjs ${PACK_ARGS[@]+"${PACK_ARGS[@]}"}
  [ -d "$APP_SRC" ] || { echo "Missing expected app: $APP_SRC" >&2; exit 1; }
  ok "Signed $APP_SRC ready"
fi

# 5. Fan out local Mac update (immediately!) AND DMG + GitHub release in parallel
if [ "$DO_LOCAL" -eq 1 ]; then
  deploy_local >"$LOG_DIR/local.log" 2>&1 &
  pids+=($!)
  names+=("local")
fi

fail=0
if [ "$DO_RELEASE" -eq 1 ]; then
  step "Building compressed DMG (v${VERSION})"
  if node scripts/build-dmg.mjs && [ -f "$DMG" ]; then
    ok "DMG ready ($(du -h "$DMG" | awk '{print $1}'))"

    # Ensure overlapped git push succeeded before creating/uploading GitHub release
    push_ok=1
    if [ -n "$p_git_push" ]; then
      if wait "$p_git_push"; then
        ok "Pushed main and v${VERSION}"
      else
        printf "[%s] ✗ git push failed:\n" "$(elapsed)" >&2
        cat "$LOG_DIR/git-push.log" >&2
        push_ok=0
        fail=1
      fi
    fi

    if [ "$push_ok" -eq 1 ]; then
      step "Publishing GitHub release v${VERSION}"
      if gh release view "v${VERSION}" >/dev/null 2>&1; then
        gh release upload "v${VERSION}" "$DMG" --clobber || fail=1
      elif [ -n "$NOTES" ]; then
        gh release create "v${VERSION}" "$DMG" --title "$VERSION" --notes "$NOTES" || fail=1
      else
        gh release create "v${VERSION}" "$DMG" --title "$VERSION" --generate-notes || fail=1
      fi
      [ "$fail" -eq 0 ] && ok "GitHub release v${VERSION} published"
    fi
  else
    printf "[%s] ✗ DMG build failed\n" "$(elapsed)" >&2
    [ -n "$p_git_push" ] && wait "$p_git_push" || true
    fail=1
  fi
fi

# Wait for remaining parallel deploy tracks (local / linux) and report results
if [ "${#pids[@]}" -gt 0 ]; then
  for i in "${!pids[@]}"; do
    name="${names[$i]}"
    if wait "${pids[$i]}"; then
      ok "${name}: $(tail -n 1 "$LOG_DIR/${name}.log")"
    else
      printf "[%s] ✗ %s failed:\n" "$(elapsed)" "$name" >&2
      cat "$LOG_DIR/${name}.log" >&2
      fail=1
    fi
  done
fi

[ "$fail" -eq 0 ] || exit 1
printf "\n✓ Shipped Barebone v%s in %s\n" "$VERSION" "$(elapsed)"
