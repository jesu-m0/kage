#!/bin/sh
# Healthcheck + self-restart + cache GC for the Acestream engine. Docker runs it INSIDE kage-acestream
# (see the `healthcheck:` block in docker-compose.yml); it is not meant to be run from the host.
#
# Why it exists: engine 3.2.11 wedges silently after a few days up. Its HTTP server keeps
# accepting connections and still answers /webui/api/service?method=get_version, but anything
# that touches the core (/ace/manifest.m3u8, /ace/getstream) never answers: kage-api times out
# on every source of every channel ("This operation was aborted") and gives up, and the
# abandoned requests stay half-closed on the engine's side forever. On 2026-09-20 that was 41
# CLOSE_WAIT sockets on :6878 and three days of "ningún link funciona" while Ace Player on a PC
# played the same ids fine. The engine log says nothing (debug level 0). A restart fixes it.
#
# The signature we check is exactly that: sockets on :6878 in CLOSE_WAIT = requests the client
# abandoned that the engine never finished. A healthy engine closes them within seconds of
# finishing the request (even a slow one); a wedged engine never does, so the count only grows.
# HUNG_MAX for FAILS_BEFORE_RESTART checks in a row → wedged. It costs nothing, opens no session
# and does not depend on the network. Plus a cheap liveness call (get_version) for a dead HTTP
# server, which we've never seen but is free to cover.
#
# DON'T replace this with a probe that makes the core resolve a content id (real or bogus).
# That was the first version: "a healthy engine rejects an impossible id in ~2s". It only held
# while the ISP was rejecting the engine's lookups fast (RST/451); the same evening the block
# switched to silently dropping packets and a perfectly healthy engine took
# 25s+ to answer anything network-bound → 3 misses → kill → 39 restarts in a loop. The engine
# needing the network to answer is not a wedge.
#
# Docker flips the container to "unhealthy" after `retries` misses but never restarts it by
# itself, and a cron or a sidecar holding the Docker socket just for this is more surface than
# it's worth. So after FAILS_BEFORE_RESTART consecutive misses the script SIGKILLs the engine
# process: start-engine (its parent shell) exits, catatonit (PID 1) follows, and
# `restart: unless-stopped` brings the container back clean. SIGKILL on purpose — a wedged
# engine may not honour SIGTERM and there is no state worth saving (live streams only).
# The miss counter lives in /tmp and is cleared before the kill, so a restart starts at zero.

HUNG_MAX="${HUNG_MAX:-4}"                   # CLOSE_WAIT sockets on :6878 that mean "wedged"
LIVENESS_URL="${LIVENESS_URL:-http://127.0.0.1:6878/webui/api/service?method=get_version}"
LIVENESS_TIMEOUT="${LIVENESS_TIMEOUT:-5}"   # seconds; answers in ~50ms even when wedged
FAILS_BEFORE_RESTART="${FAILS_BEFORE_RESTART:-3}"
ENGINE_MIN_AGE="${ENGINE_MIN_AGE:-120}"     # seconds; never count misses against a booting engine
COUNTER=/tmp/engine-healthcheck.fails
HUNG_PREV=/tmp/engine-healthcheck.hung   # last check's CLOSE_WAIT count (see "busy, not wedged")
RX_PREV=/tmp/engine-healthcheck.rx       # bytes received at the last check (see "busy, not wedged")
RX_BUSY_BYTES="${RX_BUSY_BYTES:-5000000}" # received since the last check that proves the core is moving data

# Log to the container's stdout (PID 1's) so it shows in `docker logs` / Dozzle, not only in
# `docker inspect` (which keeps just the last few healthcheck outputs).
log() { echo "engine-healthcheck: $*" | tee /proc/1/fd/1 2>/dev/null; }

# ── Cache GC ────────────────────────────────────────────────────────────────────────────────
# Second job, here for the same reason as the first (no cron, no Docker socket): engine 3.2.11
# NEVER deletes its live cache. Every session leaves live.<infohash>.N files (~500 MB chunks; a
# 2 h match leaves several GB) in .acestream_cache, inside the container's writable layer, and
# they stay until the container is recreated: kage-acestream had downloaded 46 GB since
# 2026-10-13 and kept 42 GB of it, with files from 2026-09-25 still there (the prober re-opens
# every channel every 3 h, which is what made the rest look "recent"). On 2026-10-21 that, plus
# the cine library, filled the host's disk to 100%.
# The engine's own knobs don't help: --disk-cache-limit and --live-disk-cache-size were run side
# by side with an engine without them (same channel, 200 s) and the cache grew the same, byte
# for byte; --live-cache-type memory is the crash in the EXTRA_FLAGS note of docker-compose.yml.
# Rule: every CACHE_GC_EVERY seconds, delete the files of every stream that NO process has open
# (no viewer, no prober session) and nobody has touched for CACHE_GC_MIN_AGE minutes. A stream
# being watched is never touched, not even its old chunks. Backgrounded, output discarded: it
# must never change this healthcheck's verdict.
CACHE_DIR="${CACHE_DIR:-/home/appuser/.ACEStream/.acestream_cache}"
CACHE_GC_EVERY="${CACHE_GC_EVERY:-600}"      # seconds between two sweeps
CACHE_GC_MIN_AGE="${CACHE_GC_MIN_AGE:-10}"   # minutes a stream's files must sit untouched
CACHE_GC_STAMP=/tmp/engine-cache-gc.stamp

cache_gc() {
  cd "$CACHE_DIR" 2>/dev/null || return 0
  # Streams with any file open, as "live.<infohash>" (the fd targets end in ".N").
  open=$(ls -l /proc/[0-9]*/fd 2>/dev/null | grep -o 'acestream_cache/live\.[0-9a-f]*' | sed 's|.*/||' | sort -u)
  n=0; kb=0
  for f in $(find . -maxdepth 1 -type f -name 'live.*.[0-9]*' -mmin +"$CACHE_GC_MIN_AGE"); do
    h=$(basename "$f"); h=${h%.*}
    if [ -n "$open" ] && echo "$open" | grep -qx "$h"; then continue; fi
    kb=$(( kb + $(du -k "$f" | cut -f1) ))
    rm -f "$f" && n=$(( n + 1 ))
  done
  if [ "$n" -gt 0 ]; then log "cache gc: removed $n files, $(( kb / 1024 )) MB"; fi
}

if [ -z "$(find "$CACHE_GC_STAMP" -mmin -$(( CACHE_GC_EVERY / 60 )) 2>/dev/null)" ]; then
  touch "$CACHE_GC_STAMP"
  ( cache_gc ) >/dev/null 2>&1 &
fi

# /proc/net/tcp: $2 local address (hex ip:port, 1ADE = 6878), $4 state (08 = CLOSE_WAIT).
hung=$(awk 'NR>1 && $2 ~ /:1ADE$/ && $4=="08"' /proc/net/tcp | wc -l)
code=$(curl -s --max-time "$LIVENESS_TIMEOUT" -o /dev/null -w '%{http_code}' "$LIVENESS_URL")
prev=$(cat "$HUNG_PREV" 2>/dev/null || echo 0)
echo "$hung" > "$HUNG_PREV"
# Bytes received on every non-loopback interface of this network namespace (P2P + everything).
rx=$(awk 'NR>2 { sub(/^[ \t]*/, ""); if ($0 ~ /^lo:/) next; sub(/^[^:]*:/, ""); split($0, f, " "); s += f[1] } END { printf "%.0f", s }' /proc/net/dev)
rx_prev=$(cat "$RX_PREV" 2>/dev/null || echo "$rx")
echo "$rx" > "$RX_PREV"
rx_delta=$(( rx - rx_prev ))

if [ "$hung" -lt "$HUNG_MAX" ] && [ "$code" != "000" ] && [ -n "$code" ]; then
  rm -f "$COUNTER"
  exit 0
fi

# Busy, not wedged: the count went DOWN since the last check, so the engine is still calling
# close() on abandoned requests — its loop is alive. A wedged engine never closes them (the count
# only grows). On 2026-12-08 several viewers on the VPN engine kept it at 5–11
# CLOSE_WAIT going up AND down (5→8→7, 6→10→5) and this script killed a working engine every
# ~4 min, which is what left everyone on "conectado" with no picture.
if [ "$hung" -lt "$prev" ] && [ "$code" != "000" ] && [ -n "$code" ]; then
  log "busy, not wedged: hung=$hung < $prev last check — resetting the miss count"
  rm -f "$COUNTER"
  exit 0
fi
# Same night, the direct engine: 7–8 CLOSE_WAIT not going down, yet it opened a stream in 213 ms
# and was pulling MBs from peers. A wedged core moves no data (2026-09-20: zero outbound
# connections), so megabytes received since the last check = alive, whatever the socket count.
if [ "$rx_delta" -gt "$RX_BUSY_BYTES" ] && [ "$code" != "000" ] && [ -n "$code" ]; then
  log "busy, not wedged: hung=$hung but $(( rx_delta / 1000000 )) MB received since last check — resetting the miss count"
  rm -f "$COUNTER"
  exit 0
fi

pid=$(pidof acestreamengine)
if [ -z "$pid" ]; then
  log "no acestreamengine process — nothing to restart, reporting unhealthy"
  exit 1
fi

# Seconds since the engine process started (from /proc, no ps needed): field 22 of
# /proc/<pid>/stat is its start time in clock ticks since boot.
ticks=$(getconf CLK_TCK 2>/dev/null || echo 100)
started=$(awk '{print $22}' "/proc/$pid/stat" 2>/dev/null)
now=$(awk '{print int($1)}' /proc/uptime)
age=$(( now - started / ticks ))
if [ "$age" -lt "$ENGINE_MIN_AGE" ]; then
  log "miss (hung=$hung liveness=$code) but the engine is only ${age}s old — giving it time"
  exit 1
fi

fails=$(( $(cat "$COUNTER" 2>/dev/null || echo 0) + 1 ))
echo "$fails" > "$COUNTER"
log "miss ($fails/$FAILS_BEFORE_RESTART): hung=$hung liveness=$code, engine up ${age}s"

if [ "$fails" -ge "$FAILS_BEFORE_RESTART" ]; then
  log "engine wedged — killing pid $pid so Docker restarts the container"
  rm -f "$COUNTER"
  kill -9 "$pid"
fi
exit 1
