#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

outils=$PWD/.outils
export PATH="$outils/bin:$PATH"
sources=(server web)

crap() {
    make web/node_modules/.installed
    mkdir -p target/coverage/rust
    cargo llvm-cov --manifest-path server/Cargo.toml --locked --workspace \
        --lcov --output-path target/coverage/rust/lcov.info
    # L’instrumentation ralentit chaque test : sous la charge, un test d’interface dépasse
    # les 5 s de Vitest sans rien avoir de faux. Ce passage mesure la couverture, pas la
    # vitesse : il laisse 30 s à chaque test. `npm test` garde ses 5 s.
    npm --prefix web run coverage -- --testTimeout=30000
    for rapport in target/coverage/{rust,typescript}/lcov.info; do
        if ! grep -q '^SF:' "$rapport"; then
            echo "Couverture absente de $rapport" >&2
            return 1
        fi
    done
    "$outils/venv/bin/crapper" --use-existing-coverage --threshold 30 "${sources[@]}"
}

muter() {
    make web/node_modules/.installed
    # Le rapport de mutation a ses propres tests : ils passent avant toute mutation.
    (cd scripts && "$outils/venv/bin/python" -m unittest -q test_mutations)
    # Un worker réutilise sa compilation Rust. Chaque site sélectionné est
    # rejoué, même si seuls les tests ont changé ou si la ligne est non couverte.
    PLI_MUTATION_WEB="$PWD/web" "$outils/venv/bin/python" -u scripts/mutations.py "$@"
}

fichiers_modifies() {
    local tag
    if tag=$(git describe --tags --match 'v[0-9]*' --abbrev=0 2>/dev/null); then
        echo "Base de mutation : $tag ($(git rev-parse "$tag^{commit}"))" >&2
        git diff --name-only --no-renames --diff-filter=ACMT -z "$tag" -- "${sources[@]}" || return
    else
        echo "Base de mutation : aucun tag de version accessible, toutes les sources." >&2
        git ls-files --cached -z -- "${sources[@]}" || return
    fi
    git ls-files --others --exclude-standard -z -- "${sources[@]}"
}

# Garde une part `k/n` des fichiers mutables lus sur l’entrée : un sur n, à partir du
# k-ième, dans l’ordre où ils arrivent. La CI répartit ainsi une mutation entre plusieurs
# machines.
partager() {
    local k=${1%/*} n=${1#*/} rang=0 chemin
    while IFS= read -r -d '' chemin; do
        case "$chemin" in
            *.rs|*.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs) ;;
            *) continue ;;
        esac
        if (( rang % n == k - 1 )); then
            printf '%s\0' "$chemin"
        fi
        rang=$((rang + 1))
    done
}

muter_selection() {
    local chemin
    local fichiers=()
    while IFS= read -r -d '' chemin; do
        case "$chemin" in
            *.rs|*.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs)
                if [[ -f "$chemin" ]]; then
                    fichiers+=("$chemin")
                fi
                ;;
        esac
    done
    if (( ${#fichiers[@]} )); then
        muter "${fichiers[@]}"
    else
        echo "Aucun fichier source à muter."
    fi
}

# `mutation` et `mutation-complete` acceptent `--part k/n` en premier argument : seule
# cette part de leurs fichiers est mutée.
part=
if [[ ${1-} == mutation || ${1-} == mutation-complete ]] && [[ ${2-} == --part ]]; then
    part=${3-}
    if [[ ! $part =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || (( BASH_REMATCH[1] > BASH_REMATCH[2] )); then
        echo "Usage : $0 $1 --part k/n …, avec 1 ≤ k ≤ n" >&2
        exit 2
    fi
    set -- "$1" "${@:4}"
fi

case "${1-}" in
    '')
        statut=0
        scripts/qualite.sh crap || statut=$?
        scripts/qualite.sh mutation || statut=$?
        scripts/qualite.sh dry
        exit "$statut"
        ;;
    crap)
        scripts/outils.sh qualite
        crap
        ;;
    mutation)
        shift
        scripts/outils.sh qualite
        if (( $# )); then
            for fichier in "$@"; do
                if [[ ! -f "$fichier" ]]; then
                    echo "Fichier introuvable : $fichier" >&2
                    exit 1
                fi
            done
            if [[ -n $part ]]; then
                printf '%s\0' "$@" | partager "$part" | muter_selection
            else
                muter "$@"
            fi
        elif [[ -n $part ]]; then
            fichiers_modifies | partager "$part" | muter_selection
        else
            fichiers_modifies | muter_selection
        fi
        ;;
    mutation-complete)
        if (( $# > 1 )); then
            echo "Usage : $0 mutation-complete [--part k/n]" >&2
            exit 2
        fi
        scripts/outils.sh qualite
        if [[ -n $part ]]; then
            git ls-files --cached -z -- "${sources[@]}" | partager "$part" | muter_selection
        else
            muter "${sources[@]}"
        fi
        ;;
    dry)
        scripts/outils.sh qualite && "$outils/venv/bin/dryer" --threshold 0.82 "${sources[@]}" \
            || echo "Le rapport de duplication n’a pas pu être produit." >&2
        ;;
    *)
        echo "Usage : $0 [crap | mutation [--part k/n] [fichiers…] | mutation-complete [--part k/n] | dry]" >&2
        exit 1
        ;;
esac
