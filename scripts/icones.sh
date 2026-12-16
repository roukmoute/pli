#!/usr/bin/env bash
# Régénère les icônes de repli de Pli à partir de web/public/icone.svg, avec ImageMagick 7.
# Les fichiers produits ne portent ni date ni profil : deux générations donnent les mêmes octets.
set -euo pipefail
cd "$(dirname "$0")/../web/public"
rendre() {
    magick -background none -density 768 svg:- -resize "$1" -strip \
        -define png:exclude-chunks=date,time,tIME "$2"
}
# Onglets anciens : une seule taille de 32 px.
rendre 32x32 PNG32:- < icone.svg | magick png:- -strip favicon.ico
# Écran d’accueil d’Android, d’après le manifeste.
rendre 192x192 PNG32:icone-192.png < icone.svg
rendre 512x512 PNG32:icone-512.png < icone.svg
# iOS arrondit lui-même les angles et remplit la transparence : le fond va jusqu’aux bords.
sed 's/rx="14"/rx="0"/' icone.svg | rendre 180x180 PNG32:apple-touch-icon.png
