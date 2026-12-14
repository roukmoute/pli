#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# -gt 1 || (${1-} != "" && ${1-} != mutation) ]]; then
    echo "Usage : $0 [mutation]" >&2
    exit 2
fi
if [[ -z ${PLI_APS_IMAPS_PORT:-} && -z ${PLI_APS_SMTPS_PORT:-} ]]; then
    exec bash bench/avec-greenmail.sh bash scripts/acceptation.sh "$@"
fi
shopt -s nullglob
features=(features/*.feature)
if (( ${#features[@]} == 0 )); then
    echo "Aucun fichier features/*.feature à exécuter." >&2
    exit 1
fi

racine=$PWD
export WEBMAIL_WEB_DIR="$racine/web/dist"
make web/node_modules/.installed
npm --prefix web run build
node bench/navigation.mjs --preparer
scripts/outils.sh aps
if command -v bb >/dev/null; then
    aps() { bb --config "$racine/.outils/aps/bb.edn" "$@"; }
else
    aps() { local outil=$1; shift; "$racine/.outils/bin/$outil" "$@"; }
fi

cible=${CARGO_TARGET_DIR:-server/target}
cargo build --manifest-path server/Cargo.toml --locked -p pli-acceptance --bins --target-dir "$cible"
export PATH="$(cd "$cible/debug" && pwd):$PATH"
unset PLI_ACCEPTANCE_IR
export WEBMAIL_SECRET_KEY
WEBMAIL_SECRET_KEY=$(openssl rand -hex 32)
# Seul le scénario d’expiration requiert un cookie très bref.
duree_session() {
    if [[ $1 == session-courrier ]]; then
        echo 3
    else
        echo 120
    fi
}
# Avec quatre fils par page, la boîte de recette en compte plus de trois.
taille_page() {
    if [[ $1 == pagination-des-fils ]]; then
        echo 4
    else
        echo 30
    fi
}
# Avec une limite d’un Mio, un fichier de recette suffit à être « trop gros ».
taille_piece() {
    if [[ $1 == pieces-jointes ]]; then
        echo 1
    else
        echo 25
    fi
}
# La boîte du scénario de reprise dépasse ce petit journal pendant sa coupure.
retention() {
    if [[ $1 == reprise-du-flux ]]; then echo 6; else echo 2048; fi
}
mkdir -p build/acceptance/{ir,dry}

for feature in "${features[@]}"; do
    nom=$(basename "$feature" .feature)
    ir="build/acceptance/ir/$nom.json"
    suite="acceptance/generated/$nom"
    aps gherkin-parser "$feature" "$ir"
    aps gherkin-ir-dry-checker "$ir" "build/acceptance/dry/$nom.json"
    acceptance-entrypoint-generator "$ir" "$suite"
    WEBMAIL_SESSION_TTL_SECONDS=$(duree_session "$nom") WEBMAIL_PAGE_SIZE=$(taille_page "$nom") \
        WEBMAIL_CHANGE_RETENTION=$(retention "$nom") WEBMAIL_MAX_ATTACHMENT_MB=$(taille_piece "$nom") "$suite/run"
done

if [[ ${1-} == mutation ]]; then
    for feature in "${features[@]}"; do
        nom=$(basename "$feature" .feature)
        travail="build/acceptance-mutation/$nom"
        # APS annote la feature avec son manifeste. Il travaille sur une copie.
        mkdir -p "$travail/features"
        cp "$feature" "$travail/$feature"
        echo "Rapport de mutation : $travail/rapport.json"
        # Le parcours multi-comptes ouvre deux sessions de navigateur et vérifie le dépôt SMTP par IMAP.
        # L’envoi incertain attend au-delà du délai de reprise de la file avant sa vérification,
        # la reconstruction attend la reprise de l’opération coupée, le préchargement garnit
        # d’abord une boîte de dix mille lettres. Les limites de stockage enchaînent six
        # parcours Chromium, chacun sur une boîte neuve : environ 24 s, trop près des 30 s
        # quand la machine est chargée. Les envois programmés attendent une échéance, après
        # un redémarrage, ou la fin d’un délai d’annulation. Les lettres OpenPGP tirent
        # leurs clés d’essai avant leurs parcours. Le travail au clavier fait tout le parcours,
        # envoi et archivage compris, puis referme six surimpressions.
        delai=30s
        if [[ $nom == boites-liees || $nom == reception-unifiee || $nom == envoi-incertain ||
              $nom == reconstruction-d-un-dossier || $nom == prechargement ||
              $nom == limites-de-stockage || $nom == programmer-et-annuler-un-envoi ||
              $nom == signer-et-chiffrer-avec-openpgp || $nom == clavier-et-lecteur-d-ecran ]]; then
            delai=90s
        fi
        (cd "$travail" && PLI_APS_WORKER_TIMEOUT="$delai" WEBMAIL_SESSION_TTL_SECONDS=$(duree_session "$nom") WEBMAIL_PAGE_SIZE=$(taille_page "$nom") \
            WEBMAIL_CHANGE_RETENTION=$(retention "$nom") WEBMAIL_MAX_ATTACHMENT_MB=$(taille_piece "$nom") \
            aps gherkin-mutator --feature "$feature" --level full \
            --generated-dir "$racine/acceptance/generated/$nom" --work-dir . \
            --runner-worker "acceptance-runner --worker" --json) > "$travail/rapport.json"
    done
fi
