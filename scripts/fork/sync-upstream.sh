#!/usr/bin/env bash
# Bring in the original project's new commits. Run from a clean checkout of main.
#   upstream-renamed = upstream's tree with only the rename applied; merging it keeps
#   conflicts to the places where both sides changed the same logic.
set -euo pipefail
root=$(git rev-parse --show-toplevel); cd "$root"
[ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; exit 1; }
git fetch upstream
if git merge-base --is-ancestor upstream/main upstream-renamed; then
  echo "upstream-renamed is already current"
else
  tmp=$(mktemp -d)
  git worktree add -q --detach "$tmp/w" upstream-renamed
  trap 'git -C "$root" worktree remove --force "$tmp/w"' EXIT
  ( cd "$tmp/w"
    git read-tree --reset -u upstream/main
    node "$root/scripts/fork/rename.js"
    git add -A
    commit=$(git commit-tree "$(git write-tree)" -p HEAD -p upstream/main \
      -m "sync: upstream $(git rev-parse --short upstream/main), renamed")
    git -C "$root" update-ref refs/heads/upstream-renamed "$commit" )
fi
git merge upstream-renamed
echo "Now run: npm ci && npm run build && npm test"
