#!/bin/sh
#
# GraphCall standalone installer.
#
# Downloads a self-contained bundle (a vendored Node runtime + the app) from
# GitHub Releases. No Node.js, no build tools, no npm required — ideal for a
# fresh Linux VPS over SSH.
#
#   curl -fsSL https://raw.githubusercontent.com/hossein-webdev/graphcall/main/install.sh | sh
#
# Upgrade:   run `graphcall upgrade` (or just re-run the same command).
# Uninstall: curl -fsSL .../install.sh | sh -s -- --uninstall
#
# Environment:
#   GRAPHCALL_VERSION      release tag to install (default: latest)
#   GRAPHCALL_INSTALL_DIR  bundle location   (default: ~/.graphcall)
#   GRAPHCALL_BIN_DIR      symlink location  (default: ~/.local/bin)
set -eu

REPO="hossein-webdev/graphcall"
INSTALL_DIR="${GRAPHCALL_INSTALL_DIR:-$HOME/.graphcall}"
BIN_DIR="${GRAPHCALL_BIN_DIR:-$HOME/.local/bin}"

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$BIN_DIR/graphcall"
  rm -rf "$INSTALL_DIR"
  echo "GraphCall uninstalled (removed $INSTALL_DIR and $BIN_DIR/graphcall)."
  exit 0
fi

# 1. Detect platform → target triple matching the release archives.
os="$(uname -s)"
arch="$(uname -m)"
case "$os" in
  Darwin) os="darwin" ;;
  Linux)  os="linux" ;;
  MINGW*|MSYS*|CYGWIN*)
    echo "graphcall: on Windows, open PowerShell and run:" >&2
    echo "  irm https://raw.githubusercontent.com/hossein-webdev/graphcall/main/install.ps1 | iex" >&2
    exit 1
    ;;
  *) echo "graphcall: unsupported OS '$os'." >&2; exit 1 ;;
esac
case "$arch" in
  arm64|aarch64) arch="arm64" ;;
  x86_64|amd64)  arch="x64" ;;
  *) echo "graphcall: unsupported architecture '$arch'." >&2; exit 1 ;;
esac
target="${os}-${arch}"

# 2. Resolve the version (latest release unless pinned).
#
# Resolve "latest" from the releases/latest *web* redirect, not the GitHub API:
# the unauthenticated API is rate-limited to 60 requests/hour per IP and returns
# 403 once exhausted — routine on shared/cloud hosts and CI (issue #325). The
# redirect (github.com/<repo>/releases/latest -> .../releases/tag/vX.Y.Z) has no
# such limit. Fall back to the API if the redirect can't be read.
version="${GRAPHCALL_VERSION:-}"
if [ -z "$version" ]; then
  version="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" \
    | sed -n 's#.*/releases/tag/##p')"
fi
if [ -z "$version" ]; then
  version="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n1)"
fi
[ -n "$version" ] || { echo "graphcall: could not resolve latest version; set GRAPHCALL_VERSION (e.g. GRAPHCALL_VERSION=v0.9.4)." >&2; exit 1; }
# Release tags are vX.Y.Z; accept a bare X.Y.Z in GRAPHCALL_VERSION too.
case "$version" in v*) ;; *) version="v$version" ;; esac

# 3. Download + extract the bundle.
url="https://github.com/$REPO/releases/download/$version/graphcall-${target}.tar.gz"
echo "Installing GraphCall $version ($target)..."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$url" -o "$tmp/cg.tar.gz" || { echo "graphcall: download failed: $url" >&2; exit 1; }

dest="$INSTALL_DIR/versions/$version"
rm -rf "$dest"
mkdir -p "$dest"
# Archives contain a top-level graphcall-<target>/ dir; strip it.
tar -xzf "$tmp/cg.tar.gz" -C "$dest" --strip-components=1

# 4. Symlink the launcher onto PATH and mark the current version.
mkdir -p "$BIN_DIR"
ln -sf "$dest/bin/graphcall" "$BIN_DIR/graphcall"
ln -sfn "$dest" "$INSTALL_DIR/current"

echo "Installed to $dest"
echo "Linked     $BIN_DIR/graphcall"

# 5. Prune older bundles so they don't pile up across upgrades (issue #1074).
# Each release lives in its own versions/<v> dir (~50 MB with the vendored Node
# runtime). `graphcall upgrade` re-runs this script, which drops in a new dir
# and re-points `current` + the launcher — but it never removed the old dirs, so
# they accumulated indefinitely. Keep only what we just installed ($dest) and
# delete the rest. Safe even if a daemon is still executing an older bundle: on
# POSIX the inode stays alive until that process exits, so removing the dir can't
# break a running process. (Windows installs overwrite a single dir in place and
# never reach this.) The markers below let a unit test run this exact block.
# >>> GRAPHCALL_PRUNE_OLD_VERSIONS
pruned=0
if [ -d "$INSTALL_DIR/versions" ]; then
  for d in "$INSTALL_DIR/versions"/*; do
    [ -d "$d" ] || continue
    if [ "$d" != "$dest" ]; then
      if rm -rf "$d"; then
        pruned=$((pruned + 1))
      fi
    fi
  done
fi
if [ "$pruned" -gt 0 ]; then
  echo "Removed    $pruned older version(s)"
fi
# <<< GRAPHCALL_PRUNE_OLD_VERSIONS

# 6. PATH sanity. Two ways this install can fail to be the graphcall that runs:
#   1. $BIN_DIR isn't on PATH at all.
#   2. A *different* graphcall sits earlier on PATH and shadows ours — most
#      often a stale `npm i -g graphcall`, whose launcher keeps
#      running its own version-pinned bundle, so `graphcall --version` disagrees
#      with what we just installed (issue #1071).
# Walk PATH once: note whether $BIN_DIR is present and which graphcall wins.
on_path=0
winner=""
oldifs="$IFS"; IFS=:
for dir in $PATH; do
  [ -n "$dir" ] || continue
  if [ "$dir" = "$BIN_DIR" ]; then on_path=1; fi
  if [ -z "$winner" ] && [ -x "$dir/graphcall" ] && [ ! -d "$dir/graphcall" ]; then
    winner="$dir/graphcall"
  fi
done
IFS="$oldifs"

if [ "$on_path" -eq 0 ]; then
  echo ""
  echo "$BIN_DIR is not on your PATH. Add it:"
  echo "  export PATH=\"$BIN_DIR:\$PATH\""
elif [ -n "$winner" ] && [ "$winner" != "$BIN_DIR/graphcall" ]; then
  echo ""
  echo "Warning: another graphcall is earlier on your PATH and will run instead:"
  echo "  $winner"
  echo "  (this install: $BIN_DIR/graphcall)"
  echo "If 'graphcall --version' shows an unexpected version, remove the other copy"
  echo "(e.g. 'npm rm -g graphcall') or put $BIN_DIR first on PATH."
fi

echo ""
echo "Done. Run: graphcall --help"
