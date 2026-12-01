## Recording: raw video plus an event log

`graft record start [--window chrome|--screen|--tabs] [--out dir] [--chat id]` then `graft record stop` write frames, `clip.mp4` and `events.json` (clip size, fps, start time, and each action's time, position and element box on the clip's clock). `graft record terminal --out dir --run '<command>'` adds a terminal cast. The folder is raw footage for bug reports, evals and any editor you like. See `help('video')`.
