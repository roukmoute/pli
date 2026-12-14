#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Le serveur et ses ports appartiennent uniquement à la commande lancée ici.
export COMPOSE_PROJECT_NAME="pli-greenmail-$$"
export PLI_BENCH_IMAP_PORT=0 PLI_BENCH_IMAPS_PORT=0 PLI_BENCH_SMTP_PORT=0 PLI_BENCH_SMTPS_PORT=0
export PLI_BENCH_API_PORT=0 PLI_BENCH_MERCURE_PORT=0 PLI_BENCH_REDIS_PORT=0
# Dex écrit son adresse dans ses jetons : le port de son émetteur se choisit avant lui.
PLI_BENCH_DEX_PORT=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
export PLI_BENCH_DEX_PORT
compose=(docker compose -f bench/docker-compose.yml)
trap '"${compose[@]}" down' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
python3 bench/seed.py base
imap=$("${compose[@]}" port greenmail 3143)
imaps=$("${compose[@]}" port greenmail 3993)
smtps=$("${compose[@]}" port greenmail 3465)
api=$("${compose[@]}" port greenmail 8080)
export PLI_BENCH_IMAP_PORT=${imap##*:} PLI_BENCH_IMAPS_PORT=${imaps##*:} PLI_BENCH_SMTPS_PORT=${smtps##*:}
export PLI_BENCH_API_PORT=${api##*:}
export PLI_APS_IMAPS_PORT=$PLI_BENCH_IMAPS_PORT PLI_APS_SMTPS_PORT=$PLI_BENCH_SMTPS_PORT
export PLI_APS_GREENMAIL_API="http://127.0.0.1:$PLI_BENCH_API_PORT"
if [[ ,${COMPOSE_PROFILES:-}, == *,federation,* ]]; then
    export PLI_APS_DEX_ISSUER="http://127.0.0.1:$PLI_BENCH_DEX_PORT/dex"
fi
if [[ ,${COMPOSE_PROFILES:-}, == *,diffusion,* ]]; then
    mercure=$("${compose[@]}" port mercure 80)
    redis=$("${compose[@]}" port redis 6379)
    export PLI_APS_MERCURE="http://127.0.0.1:${mercure##*:}/.well-known/mercure"
    export PLI_APS_REDIS="127.0.0.1:${redis##*:}"
fi
"$@"
