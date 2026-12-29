# Telemetry

GraphCall sends no usage data. The collection endpoint is set to `telemetry.invalid`, a name that can never resolve.

The counting code inherited from CodeGraph is still present and keeps a small local queue under `~/.graphcall/`. To switch that off too, set `DO_NOT_TRACK=1` or `GRAPHCALL_TELEMETRY=0`.
