#!/usr/bin/env bash
# Entrypoint of acestream-vpn. Starts the Acestream node on the port the VPN provider forwarded
# (gluetun writes it to the shared vpn-data volume) and watches that file: every tunnel restart —
# a country change in Kage's navbar — gets a NEW port, and an engine left on the old one is back to
# outbound-only (1–2 peers, stalls). On a change it exits, so `restart: unless-stopped` brings it
# back on the new port in a few seconds. No file (no port forwarding, or it failed) → the engine's default
# port, outbound-only, which is how it ran before.
PORT_FILE=/vpn-data/forwarded_port

read_port() { head -n1 "$PORT_FILE" 2>/dev/null | tr -dc 0-9; }

for _ in $(seq 30); do [ -n "$(read_port)" ] && break; sleep 1; done
P=$(read_port)
if [ -n "$P" ]; then
	export EXTRA_FLAGS="--port $P"
	echo "acestream-vpn: node port $P (forwarded by the VPN)"
else
	echo "acestream-vpn: no forwarded port, default node port (outbound only)"
fi

/entrypoint.sh &
ENGINE=$!

# An empty file means the tunnel is mid-restart: wait for the new port instead of reacting to it.
while kill -0 "$ENGINE" 2>/dev/null; do
	sleep 5
	N=$(read_port)
	if [ -n "$N" ] && [ "$N" != "$P" ]; then
		echo "acestream-vpn: forwarded port ${P:-none} -> $N, restarting the engine on it"
		exit 1
	fi
done
exit 1
