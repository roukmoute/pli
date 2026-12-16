#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Le serveur et ses ports appartiennent uniquement à la commande lancée ici.
export COMPOSE_PROJECT_NAME="pli-greenmail-$$"
export PLI_BENCH_IMAP_PORT=0 PLI_BENCH_IMAPS_PORT=0 PLI_BENCH_SMTP_PORT=0 PLI_BENCH_SMTPS_PORT=0
export PLI_BENCH_API_PORT=0 PLI_BENCH_TOXIPROXY_PORT=0 PLI_BENCH_PANNES_IMAPS_PORT=0
# Dex écrit son adresse dans ses jetons : le port de son émetteur se choisit avant lui.
PLI_BENCH_DEX_PORT=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
export PLI_BENCH_DEX_PORT
compose=(docker compose -f bench/docker-compose.yml)
trap '"${compose[@]}" down; rmdir "${PLI_PANNES_DISQUE:-/nonexistent}" 2>/dev/null || true' EXIT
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
commande=("$@")
if [[ ,${COMPOSE_PROFILES:-}, == *,pannes,* ]]; then
    toxiproxy=$("${compose[@]}" port toxiproxy 8474)
    pannes=$("${compose[@]}" port toxiproxy 13993)
    export PLI_BENCH_TOXIPROXY_PORT=${toxiproxy##*:} PLI_BENCH_PANNES_IMAPS_PORT=${pannes##*:}
    # Le disque plein se joue sur un tmpfs de 16 Mio, monté dans un espace de noms sans
    # privilège : seule la commande lancée ici le voit, et il disparaît avec elle.
    PLI_PANNES_DISQUE=$(mktemp -d)
    export PLI_PANNES_DISQUE
    commande=(unshare --user --map-root-user --mount bash -c \
        'mount -t tmpfs -o size=16m pli-pannes "$PLI_PANNES_DISQUE" && exec "$@"' monter "$@")
fi
"${commande[@]}"
