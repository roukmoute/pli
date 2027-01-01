#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# `mutation --part k/n` ne rejoue et ne mute qu’une feature sur n, à partir de la k-ième :
# la CI répartit ainsi la mutation des scénarios entre plusieurs machines.
mode=${1-}
part=
if [[ $mode == mutation && ${2-} == --part ]]; then
    part=${3-}
    if (( $# != 3 )) || [[ ! $part =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] ||
        (( BASH_REMATCH[1] > BASH_REMATCH[2] )); then
        echo "Usage : $0 [mutation [--part k/n]], avec 1 ≤ k ≤ n" >&2
        exit 2
    fi
elif [[ $# -gt 1 || ($mode != "" && $mode != mutation) ]]; then
    echo "Usage : $0 [mutation [--part k/n]]" >&2
    exit 2
fi
# La mutation rejoue les scénarios la nuit, sur des machines chargées : une durée mesurée
# sur un seul geste y est relevée sans être exigée. La recette normale, en CI comme en
# local, l’exige toujours.
if [[ $mode == mutation ]]; then
    export PLI_DUREES_INDICATIVES=1
fi
if [[ -z ${PLI_APS_IMAPS_PORT:-} && -z ${PLI_APS_SMTPS_PORT:-} ]]; then
    # La connexion fédérée se vérifie avec Dex, démarré à côté de GreenMail.
    export COMPOSE_PROFILES=federation
    exec bash bench/avec-greenmail.sh bash scripts/acceptation.sh "$@"
fi
shopt -s nullglob
features=(features/*.feature)
if (( ${#features[@]} == 0 )); then
    echo "Aucun fichier features/*.feature à exécuter." >&2
    exit 1
fi
if [[ -n $part ]]; then
    choisies=()
    for rang in "${!features[@]}"; do
        if (( rang % ${part#*/} == ${part%/*} - 1 )); then
            choisies+=("${features[rang]}")
        fi
    done
    if (( ${#choisies[@]} == 0 )); then
        echo "Aucune feature dans la part $part."
        exit 0
    fi
    features=("${choisies[@]}")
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
# Avec un quota d’un Mio, quelques fichiers de recette suffisent à le remplir.
quota_fichiers() {
    if [[ $1 == mes-fichiers ]]; then echo 1; else echo 1024; fi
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
        WEBMAIL_CHANGE_RETENTION=$(retention "$nom") WEBMAIL_MAX_ATTACHMENT_MB=$(taille_piece "$nom") \
        WEBMAIL_FILES_QUOTA_MB=$(quota_fichiers "$nom") "$suite/run"
done

if [[ $mode == mutation ]]; then
    # Un mutant survivant fait échouer le contrôle, après la mutation de toutes les features.
    survivantes=()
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
        # envoi et retour aux résultats compris, puis referme six surimpressions. La lecture sur
        # téléphone enchaîne deux parcours de navigateur : environ 30 s, autant que le délai,
        # et onze mutants sur treize finissaient en erreur la nuit du 18 décembre.
        delai=30s
        if [[ $nom == boites-liees || $nom == reception-unifiee || $nom == envoi-incertain ||
              $nom == reconstruction-d-un-dossier || $nom == prechargement ||
              $nom == limites-de-stockage || $nom == programmer-et-annuler-un-envoi ||
              $nom == signer-et-chiffrer-avec-openpgp || $nom == clavier-et-lecteur-d-ecran ||
              $nom == lire-sur-telephone ]]; then
            delai=90s
        fi
        (cd "$travail" && PLI_APS_WORKER_TIMEOUT="$delai" WEBMAIL_SESSION_TTL_SECONDS=$(duree_session "$nom") WEBMAIL_PAGE_SIZE=$(taille_page "$nom") \
            WEBMAIL_CHANGE_RETENTION=$(retention "$nom") WEBMAIL_MAX_ATTACHMENT_MB=$(taille_piece "$nom") \
            WEBMAIL_FILES_QUOTA_MB=$(quota_fichiers "$nom") aps gherkin-mutator --feature "$feature" --level full \
            --generated-dir "$racine/acceptance/generated/$nom" --work-dir . \
            --runner-worker "acceptance-runner --worker" --json) > "$travail/rapport.json" ||
            survivantes+=("$nom")
    done
    if (( ${#survivantes[@]} )); then
        echo "Mutants survivants ou en erreur : ${survivantes[*]}" >&2
        exit 1
    fi
fi
