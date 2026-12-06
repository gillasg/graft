#!/usr/bin/env bash
# Mirrors this skill into the workspace and the two global skill folders. Edit the copy in the
# Graft repo, then run this so every agent sees the same files. Usage: install.sh [workspace-root]
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
workspace=${1:-}
if [[ -n "$workspace" ]]; then
  target="$workspace/.agents/skills/launch-video"
  if [[ "$here" != "$target" ]]; then
    mkdir -p "$target"
    # Copy only the skill; no staging output, beats or probe frames.
    if command -v rsync >/dev/null; then
      rsync -a --delete \
        --exclude 'beats/' --exclude 'probe/' --exclude 'frames*' --exclude 'shots/' \
        --exclude '*.mp4' --exclude 'sheet.png' --exclude 'outro.png' \
        "$here/" "$target/"
    else
      rm -rf "$target"
      mkdir -p "$target"
      (cd "$here" && tar --exclude=beats --exclude=probe --exclude='frames*' --exclude=shots \
        --exclude='*.mp4' --exclude=sheet.png --exclude=outro.png -cf - .) | (cd "$target" && tar -xf -)
    fi
  fi
else
  target="$here"
fi
for root in "$HOME/.agents/skills" "$HOME/.claude/skills"; do
  mkdir -p "$root"
  ln -sfn "$target" "$root/launch-video"
done
echo "installed $target"
echo "linked $HOME/.agents/skills/launch-video and $HOME/.claude/skills/launch-video"
