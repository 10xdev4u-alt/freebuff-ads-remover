#!/usr/bin/env bash
set -euo pipefail

EXTENSION_DIR="${FREEBUFF_ADS_REMOVER_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
FREEBUFF_CMD="${FREEBUFF_CMD:-freebuff}"
# Per-user extract root: a world-shared /tmp path lets another local user
# pre-create it, making our `rm -rf` fail under `set -e` and blocking every
# launch. XDG_RUNTIME_DIR is per-user tmpfs when available.
EXTRACT_ROOT="${FREEBUFF_EXTRACT_DIR:-${XDG_RUNTIME_DIR:-/tmp}/freebuff-ads-remover-$UID/extract}"

is_appimage() {
  local file="$1"
  [[ -f "$file" ]] || return 1
  local magic
  magic=$(xxd -l 4 -p "$file" 2>/dev/null || od -A n -t x1 -N 4 "$file" 2>/dev/null | tr -d ' ')
  [[ "$magic" == "7f454c46" ]]
}

# Freebuff ships versioned assets (Freebuff-0.0.208-linux-x86_64.AppImage) and
# the site also hands out cache-busted names (Freebuff-b56atg.AppImage). Read
# the version from the filename when it is there so an older download cannot
# win just because it was touched later.
appimage_version() {
  local name
  name=$(basename "$1")
  sed -nE 's/.*[Ff]reebuff-([0-9]+\.[0-9]+\.[0-9]+).*/\1/p' <<<"$name"
}

appimage_is_newer() {
  local a="$1" b="$2" va vb ma mb
  va=$(appimage_version "$a")
  vb=$(appimage_version "$b")
  if [[ -n "$va" && -n "$vb" && "$va" != "$vb" ]]; then
    [[ "$(printf '%s\n%s\n' "$va" "$vb" | sort -V | tail -n 1)" == "$va" ]]
    return
  fi
  # A versionless name (cache-busted download) has no comparable version, so
  # fall back to mtime rather than always preferring the versioned file.
  ma=$(stat -c %Y "$a" 2>/dev/null || echo 0)
  mb=$(stat -c %Y "$b" 2>/dev/null || echo 0)
  (( ma > mb ))
}

find_appimage() {
  if [[ -n "${FREEBUFF_APPIMAGE:-}" ]] && is_appimage "$FREEBUFF_APPIMAGE"; then
    echo "$FREEBUFF_APPIMAGE"
    return 0
  fi

  local paths=(
    "$HOME/.local/bin/freebuff-app"
    "$HOME/Applications/freebuff.AppImage"
    "/opt/freebuff/freebuff.AppImage"
    "/usr/local/bin/freebuff-app"
  )

  for path in "${paths[@]}"; do
    if is_appimage "$path"; then
      echo "$path"
      return 0
    fi
  done

  # Upstream releases land wherever the browser put them, not at a fixed name.
  local best="" candidate
  while IFS= read -r candidate; do
    [[ -n "$candidate" ]] || continue
    is_appimage "$candidate" || continue
    if [[ -z "$best" ]] || appimage_is_newer "$candidate" "$best"; then
      best="$candidate"
    fi
  done < <(find "$HOME/Applications" "$HOME/Downloads" "$HOME/.local/bin" \
    -maxdepth 1 -type f -iname 'freebuff*.appimage' 2>/dev/null)
  if [[ -n "$best" ]]; then
    echo "$best"
    return 0
  fi

  if command -v "$FREEBUFF_CMD" &>/dev/null; then
    local resolved
    resolved=$(readlink -f "$(command -v "$FREEBUFF_CMD")" 2>/dev/null || command -v "$FREEBUFF_CMD")
    if is_appimage "$resolved"; then
      echo "$resolved"
      return 0
    fi
    echo "$resolved"
    return 0
  fi

  return 1
}

# Extracts the AppImage (re-extracting when it changed, so app updates get a
# fresh app.asar for the patch step to inject into).
extract_appimage() {
  local appimage="$1"
  local extract_dir="$2"
  local squashfs_root="$extract_dir/squashfs-root"
  local stamp="$extract_dir/.appimage-sha"

  local sum
  sum=$(sha256sum "$appimage" | awk '{print $1}')

  if [[ -f "$squashfs_root/AppRun" && -f "$stamp" && "$(cat "$stamp")" == "$sum" ]]; then
    echo "$squashfs_root"
    return 0
  fi

  rm -rf "$extract_dir"
  mkdir -p "$extract_dir"

  local prev_dir
  prev_dir=$(pwd)
  cd "$extract_dir"
  local extract_status=0
  "$appimage" --appimage-extract >/dev/null 2>&1 || extract_status=$?
  cd "$prev_dir"

  # A partial extract that happens to contain AppRun must not be cached: the
  # stamp is what makes the next launch skip extraction.
  if (( extract_status != 0 )); then
    echo "AppImage extraction failed (exit $extract_status)" >&2
    rm -rf "$extract_dir"
    return 1
  fi
  if [[ ! -f "$squashfs_root/AppRun" || ! -d "$squashfs_root/resources" ]]; then
    echo "AppImage extraction incomplete" >&2
    rm -rf "$extract_dir"
    return 1
  fi

  echo "$sum" >"$stamp"
  echo "$squashfs_root"
}

find_electron_binary() {
  local extract_dir="$1"

  local electron_bin
  electron_bin=$(find "$extract_dir" -maxdepth 1 -type f -executable -size +50M 2>/dev/null | head -1)

  if [[ -n "$electron_bin" ]]; then
    echo "$electron_bin"
    return 0
  fi

  return 1
}

# Prints "<name> <version>" for a payload resources dir, or nothing.
payload_version() {
  "$NODE_BIN" "$EXTENSION_DIR/scripts/payload-version.mjs" "$1" 2>/dev/null || true
}

# 0 when $1 is a strictly newer version than $2.
is_newer_version() {
  [[ -n "${1:-}" && -n "${2:-}" && "$1" != "$2" ]] || return 1
  [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" == "$1" ]]
}

# Prints FUSE mount roots that back currently running AppImage payloads.
find_live_payloads() {
  local exe target root
  for exe in /proc/[0-9]*/exe; do
    target=$(readlink "$exe" 2>/dev/null || true)
    case "$target" in
      /tmp/.mount_*/*)
        root=$(dirname "$target")
        if [[ -d "$root/resources" ]]; then
          echo "$root"
        fi
        ;;
    esac
  done | sort -u
}

# The in-app updater restarts Freebuff straight from its temp download,
# bypassing this launcher — leaving the AppImage on disk (and our extract)
# a version behind. When a running Freebuff payload is newer than the
# extract, copy it over and use it from now on.
adopt_live_payload() {
  local extract_dir="$1"
  local squashfs_root="$extract_dir/squashfs-root"

  # Fast path: no live AppImage mounts, nothing to adopt.
  if ! compgen -G "/tmp/.mount_*" >/dev/null; then
    return 1
  fi

  local current_ver=""
  if [[ -d "$squashfs_root/resources" ]]; then
    current_ver=$(payload_version "$squashfs_root/resources" | awk '{print $2}')
  fi

  local mount_roots
  mapfile -t mount_roots < <(find_live_payloads)
  local mount_root mount_info mount_name mount_ver
  for mount_root in ${mount_roots[@]+"${mount_roots[@]}"}; do
    mount_info=$(payload_version "$mount_root/resources")
    mount_name=$(awk '{print $1}' <<<"$mount_info")
    mount_ver=$(awk '{print $2}' <<<"$mount_info")
    case "$mount_name" in
      *[Ff]reebuff*) ;;
      *) continue ;;
    esac
    [[ -n "$mount_ver" ]] || continue
    if [[ -z "$current_ver" ]] || is_newer_version "$mount_ver" "$current_ver"; then
      say "Adopting running Freebuff $mount_ver payload (updater bypassed the launcher)"
      local stage_dir="$extract_dir.adopt-tmp"
      rm -rf "$stage_dir"
      mkdir -p "$stage_dir"
      if ! cp -a "$mount_root/." "$stage_dir/squashfs-root/"; then
        echo "Payload copy failed; keeping existing install." >&2
        rm -rf "$stage_dir"
        return 1
      fi
      # Verify what we actually copied before committing it: cp -a succeeds on
      # a truncated tree, and .adopted-version is a claim, not a check.
      local staged_ver
      staged_ver=$(payload_version "$stage_dir/squashfs-root/resources" | awk '{print $2}')
      if [[ "$staged_ver" != "$mount_ver" || ! -f "$stage_dir/squashfs-root/resources/app.asar" ]]; then
        echo "Adopted payload failed verification; keeping existing install." >&2
        rm -rf "$stage_dir"
        return 1
      fi
      echo "$mount_ver" >"$stage_dir/.adopted-version"
      rm -rf "$extract_dir"
      mv "$stage_dir" "$extract_dir"
      return 0
    fi
  done
  return 1
}

patch_resources() {
  local resources_dir="$1"

  if [[ ! -f "$resources_dir/app.asar" && ! -f "$resources_dir/app.asar.orig" ]]; then
    echo "No app.asar found in $resources_dir — cannot install the ads remover into this build." >&2
    return 1
  fi

  echo "Patching:  $resources_dir"
  if ! FREEBUFF_ADS_REMOVER_ENTRY="$EXTENSION_ENTRY" \
    "$NODE_BIN" "$EXTENSION_DIR/scripts/patch-freebuff-app.mjs" "$resources_dir"; then
    echo "Patching failed. Launching unpatched (fail-open)." >&2
    return 1
  fi
}

# Serialize extract/patch across concurrent launchers: they share
# EXTRACT_ROOT, and a second launcher's `rm -rf` would delete the first
# one's in-flight tree (or kill a host already running from it).
HAVE_FLOCK=0
release_launcher_lock() {
  if (( HAVE_FLOCK )); then
    flock -u 9 || true
    HAVE_FLOCK=0
  fi
}

# stdout can be a closed pipe (the .desktop entry uses Terminal=false). A
# failing informational echo must not abort the launcher before exec.
say() { echo "$@" || true; }

# A builtin echo cannot be rescued by `|| true` when its pipe reader closes:
# SIGPIPE kills the shell itself. Redirect our own diagnostics to a regular,
# writable log before any informational output happens. Keep it a function so
# sourcing the launcher for tests stays inert.
redirect_own_output() {
  FREEBUFF_LOG="${FREEBUFF_LOG:-$HOME/.config/freebuff-desktop/launch.log}"
  mkdir -p "$(dirname "$FREEBUFF_LOG")"
  : >>"$FREEBUFF_LOG"
  exec >>"$FREEBUFF_LOG" 2>&1
}

# Mirror src/config.ts: any non-default profile lives in <base>/profiles/<id>.
user_config_dir() {
  local base="${FREEBUFF_CONFIG_DIR:-$HOME/.config/freebuff-ads-remover}"
  if [[ -n "${FREEBUFF_PROFILE:-}" && "${FREEBUFF_PROFILE}" != "default" ]]; then
    printf '%s/profiles/%s\n' "$base" "$FREEBUFF_PROFILE"
  else
    printf '%s\n' "$base"
  fi
}

# Environment variables that can change, break, or hijack the patched app and
# the node/bun children it spawns. The .desktop entry launches us from the GUI
# session, so anything exported there reaches Electron and its orchestrator
# unless we drop it here. These have no legitimate use on this launch path:
#   ELECTRON_RUN_AS_NODE      turns the app into a plain Node process
#   ELECTRON_NO_ASAR          disables asar, where our patch lives
#   ELECTRON_OVERRIDE_DIST_PATH / _INSTALL_* / _DEBUG_*  redirect the runtime
#   ELECTRON_ENABLE_LOGGING / _LOG_FILE / _LOG_ASAR_READS / _ENABLE_STACK_DUMPING
#                             leak internals or write to an attacker-chosen path
#   NODE_OPTIONS / NODE_PATH  inject code or modules into every helper
#   LD_PRELOAD                native code injection
# Deliberately kept: HOME/PATH/XDG_*/DISPLAY/DBUS (GUI launch), LD_LIBRARY_PATH
# (GPU/driver stacks), NODE_EXTRA_CA_CERTS (corporate-proxy trust).
SANITIZED_ENV_VARS=(
  ELECTRON_RUN_AS_NODE
  ELECTRON_NO_ASAR
  ELECTRON_OVERRIDE_DIST_PATH
  ELECTRON_INSTALL_PLATFORM
  ELECTRON_INSTALL_ARCH
  ELECTRON_DEBUG_DRAGON
  ELECTRON_FORCE_WINDOW_MENU_BAR
  ELECTRON_TRASH
  ELECTRON_ENABLE_LOGGING
  ELECTRON_LOG_FILE
  ELECTRON_LOG_ASAR_READS
  ELECTRON_ENABLE_STACK_DUMPING
  NODE_OPTIONS
  NODE_PATH
  LD_PRELOAD
)

sanitize_env() {
  local name
  for name in "${SANITIZED_ENV_VARS[@]}"; do
    unset "$name" 2>/dev/null || true
  done
}

main() {
  # Keep our own output off a potentially closed stdout pipe before any echo.
  redirect_own_output
  # Drop hostile vars before any helper runs, so they cannot reach the node
  # scripts below or the final exec of the Electron binary.
  sanitize_env

  if command -v flock >/dev/null 2>&1; then
    # Keep the lock in a per-user directory instead of a predictable name
    # directly in world-writable /tmp. There another local user can pre-create
    # that name as a directory (every launch dies opening it) or as a symlink
    # (the `exec 9>` open truncates whatever victim file it points at).
    LOCK_DIR="${XDG_RUNTIME_DIR:-${HOME}/.cache}/freebuff-ads-remover"
    mkdir -p "$LOCK_DIR"
    exec 9>"$LOCK_DIR/launch.lock"
    if ! flock -w 120 9; then
      echo "Another launcher is extracting/patching; try again shortly." >&2
      exit 1
    fi
    HAVE_FLOCK=1
  fi

  # Freebuff's Electron main process (and its bun orchestrator child) write to
  # stdout/stderr. The launcher's own descriptors were redirected to the log at
  # startup; the final exec repeats that sink for the app process explicitly.
  # --repair: force a clean re-extract + re-patch (use after a bad update).
  local repair=0
  if [[ "${1:-}" == "--repair" ]]; then
    repair=1
    shift
  fi
  if (( repair )) && [[ -d "$EXTRACT_ROOT" ]]; then
    echo "Repair mode: clearing extract dir $EXTRACT_ROOT" >&2
    rm -rf "$EXTRACT_ROOT"
  fi

  local app_path
  if ! app_path=$(find_appimage); then
    echo "Freebuff Desktop not found. Install it first: https://freebuff.com/desktop" >&2
    exit 1
  fi

  EXTENSION_ENTRY="$EXTENSION_DIR/dist/bootstrap.js"
  if [[ ! -f "$EXTENSION_ENTRY" ]]; then
    echo "Extension not built. Run: npm install && npm run build" >&2
    exit 1
  fi

  # Prefer a working node binary: GUI sessions often expose a broken
  # wrapper (e.g. DeepSeek harness) ahead of the real runtime.
  NODE_BIN=""
  for candidate in \
    /usr/bin/node \
    /usr/local/bin/node \
    "$HOME/.local/share/mise/shims/node" \
    "$HOME/.nvm/versions/node"/*/bin/node \
    "$(command -v node 2>/dev/null || true)"; do
    [[ -x "$candidate" ]] || continue
    if "$candidate" --version >/dev/null 2>&1; then
      NODE_BIN="$candidate"
      break
    fi
  done
  if [[ -z "$NODE_BIN" ]]; then
    echo "node is required to patch the app. Install Node.js >= 20 first." >&2
    exit 1
  fi

  say "Freebuff Ads Remover"
  say "Extension: $EXTENSION_ENTRY"
  say "Freebuff:  $app_path"
  say ""

  # Self-heal after in-place updater restarts (see adopt_live_payload).
  adopt_live_payload "$EXTRACT_ROOT" || true

  # Electron ignores --require / NODE_OPTIONS for packaged apps; the extension
  # is loaded by patching the app payload (see scripts/patch-freebuff-app.mjs).
  # Hostile Electron/node vars were already dropped by sanitize_env.
  export FREEBUFF_ADS_REMOVER_ENTRY="$EXTENSION_ENTRY"

  if is_appimage "$app_path"; then
    local squashfs_root
    if [[ -f "$EXTRACT_ROOT/.adopted-version" && "$app_path" -ot "$EXTRACT_ROOT/.adopted-version" && -f "$EXTRACT_ROOT/squashfs-root/AppRun" ]]; then
      say "Using adopted Freebuff $(cat "$EXTRACT_ROOT/.adopted-version") payload (AppImage on disk is older)"
      squashfs_root="$EXTRACT_ROOT/squashfs-root"
    else
      rm -f "$EXTRACT_ROOT/.adopted-version"
      if ! squashfs_root=$(extract_appimage "$app_path" "$EXTRACT_ROOT"); then
        echo "Failed to extract AppImage" >&2
        exit 1
      fi
    fi

    local electron_bin
    if ! electron_bin=$(find_electron_binary "$squashfs_root"); then
      echo "Failed to find Electron binary in AppImage" >&2
      exit 1
    fi

    # Feed sync (opt-in): fetch + verify + materialize a signed heal manifest.
    # Fail-open: any failure leaves the existing rules in place.
    USER_CONFIG_DIR="$(user_config_dir)"
    USER_CONFIG="$USER_CONFIG_DIR/config.json"
    FEED_ENABLED="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" feed.enabled 2>/dev/null || echo false)"
    FEED_URL="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" feed.url 2>/dev/null || echo "")"
    FEED_KEY="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" feed.publicKey 2>/dev/null || echo "")"
    FEED_PREV_KEY="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" feed.previousPublicKey 2>/dev/null || echo "")"
    FEED_KILL="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" feed.killSwitch 2>/dev/null || echo false)"
    FEED_MAX="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" feed.maxRules 2>/dev/null || echo 25)"
    if [[ "$FEED_ENABLED" == "true" ]]; then
      FEED_PUBLIC_KEY="$FEED_KEY" FEED_PREVIOUS_PUBLIC_KEY="$FEED_PREV_KEY" FREEBUFF_FEED_KILL_SWITCH="$FEED_KILL" FREEBUFF_FEED_MAX_RULES="$FEED_MAX" "$NODE_BIN" "$EXTENSION_DIR/scripts/feed-sync.mjs" --manifest "${FREEBUFF_FEED_URL:-$FEED_URL}" --config-dir "$USER_CONFIG_DIR" || echo "Feed sync failed; continuing with existing rules." >&2
    fi

    # Inbound relay (opt-in): submit redacted miss envelopes. Fail-open.
    INBOUND_ENABLED="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" inbound.enabled 2>/dev/null || echo false)"
    INBOUND_URL="${FREEBUFF_INBOUND_URL:-$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" inbound.submitUrl 2>/dev/null || echo "")}"
    if [[ "$INBOUND_ENABLED" == "true" && -n "$INBOUND_URL" ]]; then
      "$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" submit-misses --url "$INBOUND_URL" >/dev/null 2>&1 || echo "Inbound submit failed; continuing." >&2
    fi

    # patch_resources reports its own failure; keep the documented fail-open
    # behaviour instead of letting `set -e` abort before exec.
    patch_resources "$squashfs_root/resources" || true

    # Outbound relay (opt-in): submit wild outcome envelopes. Fail-open.
    OUTBOUND_ENABLED="$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" outbound.enabled 2>/dev/null || echo false)"
    OUTBOUND_URL="${FREEBUFF_OUTBOUND_URL:-$("$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" config-get --dir "$USER_CONFIG" outbound.submitUrl 2>/dev/null || echo "")}"
    if [[ "$OUTBOUND_ENABLED" == "true" && -n "$OUTBOUND_URL" ]]; then
      "$NODE_BIN" "$EXTENSION_DIR/bin/farbuff.mjs" submit-outcomes --url "$OUTBOUND_URL" >/dev/null 2>&1 || echo "Outbound submit failed; continuing." >&2
    fi

    # Integrity check: confirm the loader marker survived into the repacked asar.
    # If an updater or a partial write stripped it, re-patch (idempotent).
    if ! "$NODE_BIN" "$EXTENSION_DIR/scripts/check-injection.mjs" "$squashfs_root/resources/app.asar" 2>/dev/null; then
      echo "Injection marker missing after patch — re-patching..." >&2
      patch_resources "$squashfs_root/resources" || echo "Re-patch failed; launching unpatched (fail-open)." >&2
    fi

    # Audit at patch time: catch new ad surfaces before launch.
    if [[ -x "$NODE_BIN" && -f "$EXTENSION_DIR/scripts/audit-endpoints.mjs" ]]; then
      if ! "$NODE_BIN" "$EXTENSION_DIR/scripts/audit-endpoints.mjs" "$squashfs_root/resources" >>"$FREEBUFF_LOG" 2>&1; then
        echo "WARNING: audit found gaps in the patched payload — see $FREEBUFF_LOG" >&2
      fi
    fi

    say "Electron:  $electron_bin"
    say ""

    # Release before exec: the lock must not be held by the running host.
    release_launcher_lock
    exec "$electron_bin" --no-sandbox "$@" >>"$FREEBUFF_LOG" 2>&1
  fi

  # Non-AppImage install: look for the app payload next to the binary.
  local resolved
  resolved=$(readlink -f "$(command -v "$FREEBUFF_CMD")" 2>/dev/null || command -v "$FREEBUFF_CMD")
  local resources_dir
  for candidate in \
    "$(dirname "$resolved")/resources" \
    "$(dirname "$resolved")/../resources" \
    "$(dirname "$resolved")/../lib/freebuff/resources" \
    "$(dirname "$resolved")/../lib/freebuff-desktop/resources"; do
    if [[ -f "$candidate/app.asar" || -f "$candidate/app.asar.orig" ]]; then
      resources_dir="$candidate"
      break
    fi
  done

  if [[ -z "${resources_dir:-}" ]]; then
    echo "Could not locate Freebuff's app.asar next to $resolved." >&2
    echo "Ads removal needs the AppImage build, or an install where the app payload is writable." >&2
    exit 1
  fi

  patch_resources "$resources_dir"
  release_launcher_lock
  exec "$FREEBUFF_CMD" "$@" >>"$FREEBUFF_LOG" 2>&1
}

main "$@"
