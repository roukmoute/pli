#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Les tests de pannes portent le préfixe `pannes` : `pannes_…` pour le service, « pannes : … »
# pour le navigateur. Ceux du banc demandent Toxiproxy, entre le webmail et l’IMAPS de
# GreenMail, et un petit tmpfs pour le disque plein ; le banc s’arrête avec eux.
npm --prefix web test -- -t '^pannes : '
export COMPOSE_PROFILES=pannes
exec bash bench/avec-greenmail.sh cargo test --manifest-path server/Cargo.toml \
    --locked --workspace --tests -- --include-ignored pannes_
