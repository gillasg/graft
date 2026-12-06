#!/usr/bin/env bash
# Creates a launch-video working directory. Usage: new.sh <dir> [real|mock]
#   real (default): template/real.html, a story over frozen pages of the real Graft UI (beats/).
#   mock: also template/real.html; Graft has no separate hand-built mock template. Build one by
#         editing story.html directly only for a surface a staging cannot draw.
set -euo pipefail
dir=${1:?usage: new.sh <dir> [real|mock]}
mode=${2:-real}
skill=$(cd "$(dirname "$0")/.." && pwd)
case "$mode" in
  real|mock) template=template/real.html ;;
  *) echo "mode is real or mock" >&2; exit 2 ;;
esac
if [ -e "$dir/story.html" ]; then echo "$dir/story.html already exists" >&2; exit 1; fi
mkdir -p "$dir/beats"
cp "$skill/$template" "$dir/story.html"
cp "$skill/assets/kit.js" "$skill/assets/geist-latin.woff2" "$dir/"
cp "$skill/assets/graft-icon.svg" "$dir/logo.svg"
cp "$skill/assets/graft-icon-128.png" "$dir/logo.png"
echo "$dir is ready ($mode): edit $dir/story.html"
