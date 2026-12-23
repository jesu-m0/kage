#!/usr/bin/env bash
# Runs the API and the web together. If either one stops, the container stops too, and Docker's
# restart policy brings both back.
(cd /app/api && PORT=8080 exec node src/server.js) &
api=$!
(cd /app/web && PORT=3000 HOSTNAME=0.0.0.0 exec node server.js) &
web=$!

trap 'kill "$api" "$web" 2>/dev/null; wait; exit 0' TERM INT

wait -n
code=$?
echo "one of the two processes stopped (exit code $code): stopping the container" >&2
kill "$api" "$web" 2>/dev/null
wait
exit 1
