#!/bin/bash
# Runs the node checks on a fresh local devnet and writes chain.jsonl into RUNDIR. About 6 minutes.
# usage: run.sh NODEDIR RUNDIR
#   NODEDIR: an unpacked cardano-node 12.0.1 release (has bin/cardano-node, cardano-cli, cardano-testnet, bech32)
#   RUNDIR:  a new folder with a short path (its socket's path must stay under 104 characters)
# The node listens on 127.0.0.1 only (port: PORT, 37701 if unset), has no peers, and is stopped at the end.
set -euo pipefail
[ $# = 2 ] || { sed -n 2,7p "$0"; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd); B=$(cd "$1/bin" && pwd); PORT=${PORT:-37701}
[ -e "$2" ] && { echo "$2 exists already"; exit 1; }
"$B/cardano-node" --version | grep -q '^cardano-node 12\.0\.1 ' || { echo "not cardano-node 12.0.1"; exit 1; }
mkdir -p "$2"; RUN=$(cd "$2" && pwd); ENV=$RUN/env; K=$ENV/pools-keys/pool1
export CARDANO_NODE=$B/cardano-node CARDANO_CLI=$B/cardano-cli
# One pool, 1-second slots, a block every 20 seconds on average, as on mainnet.
"$B/cardano-testnet" create-env --num-pool-nodes 1 --testnet-magic 42 --epoch-length 3000 --slot-length 1 \
  --active-slots-coeff 0.05 --output "$ENV" > "$RUN/create-env.log" 2>&1
python3 -I -B "$HERE/genesis.py" "$ENV" "$B/cardano-cli"
"$B/cardano-node" run --config "$ENV/configuration.yaml" --topology "$ENV/node-data/node1/topology.json" \
  --database-path "$RUN/db" --socket-path "$RUN/n.sock" --host-addr 127.0.0.1 --port "$PORT" \
  --shelley-kes-key "$K/kes.skey" --shelley-vrf-key "$K/vrf.skey" --shelley-operational-certificate "$K/opcert.cert" \
  --byron-delegation-certificate "$K/byron-delegation.cert" --byron-signing-key "$K/byron-delegate.key" \
  > "$RUN/node.log" 2>&1 &
PID=$!; echo "node $PID"
stop() { kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true
  if kill -0 "$PID" 2>/dev/null; then echo "node $PID still runs"; else echo "node $PID stopped"; fi; }
trap stop EXIT
python3 -I -B "$HERE/cases.py" "$B" "$RUN"
