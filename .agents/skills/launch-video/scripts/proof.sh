#!/usr/bin/env bash
# Records the raw, unedited proof clip that ships beside a launch video. One take, no cuts, no
# speed changes: the same task a viewer can rerun. Uses its own staging Chrome, never the
# `recording` profile. Usage: proof.sh <dir> "<task>" [--browser <name>]
set -euo pipefail
dir=$(cd "${1:?usage: proof.sh <dir> \"<task>\" [--browser name]}" && pwd)
task=${2:?give the task text to run, in quotes}
browser=${LAUNCH_VIDEO_BROWSER:-launch}
shift 2 || true
while [ $# -gt 0 ]; do
  case "$1" in
    --browser) browser=${2:?--browser needs a name}; shift 2 ;;
    *) echo "unknown flag: $1" >&2; exit 2 ;;
  esac
done
command -v graft >/dev/null || { echo "graft is not on PATH" >&2; exit 1; }
command -v ffprobe >/dev/null || { echo "ffprobe is not on PATH" >&2; exit 1; }
[ "$browser" = "recording" ] && { echo "refusing the recording profile; use a launch staging browser" >&2; exit 1; }

mkdir -p "$dir/raw"
# The X pointer is not part of the product; park it in the corner when there is a display.
if [ -n "${DISPLAY:-}" ] && command -v xdotool >/dev/null; then
  read -r w h < <(xdotool getdisplaygeometry)
  xdotool mousemove "$((w - 4))" "$((h - 4))" || true
fi

graft record start --window chrome --browser "$browser" --fps 30 --out "$dir/raw"
set +e
graft run --browser "$browser" --max-minutes 3 --json "$task" >"$dir/raw/run.json" 2>"$dir/raw/run.err"
run_rc=$?
set -e
chat_id=$(python3 - "$dir/raw/run.json" <<'PY'
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
    if isinstance(rows, dict): rows = [rows]
    print(next((r.get("chatId", "") for r in rows if r.get("chatId")), ""))
except Exception:
    print("")
PY
)
stop_args=(--out "$dir/raw")
[ -n "$chat_id" ] && stop_args+=(--chat "$chat_id")
graft record stop "${stop_args[@]}"

# A stream copy is still the same frames; it only gives the deliverable a stable name.
ffmpeg -hide_banner -loglevel error -y -i "$dir/raw/clip.mp4" -c copy -movflags +faststart "$dir/proof.mp4"
duration=$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$dir/proof.mp4")
python3 - "$dir/proof.json" "$duration" "$browser" "$chat_id" "$run_rc" "$task" <<'PY'
import json, sys
path, duration, browser, chat_id, run_rc, task = sys.argv[1:]
json.dump({
    "clip": "proof.mp4",
    "seconds": round(float(duration), 2),
    "browser": browser,
    "chatId": chat_id or None,
    "exitCode": int(run_rc),
    "task": task,
    "edited": False,
}, open(path, "w"), indent=2)
open(path, "a").write("\n")
PY
echo "proof -> $dir/proof.mp4 (${duration}s, unedited)"
[ "$run_rc" -eq 0 ] || echo "the task exited $run_rc; keep the end card honest about it" >&2
