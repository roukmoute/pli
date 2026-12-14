"""Rejoue les sites avec le mutateur épinglé et vérifie chaque survivant."""

import hashlib
import os
from pathlib import Path
import re
import sys
import tomllib

from mutator import workers
from mutator.cli import Options, select_files
from mutator.engine import mutate_file, restore_backups
from mutator.runner import CommandRunner

# Les importeurs d’un module muté sont copiés dans le travailleur : Vite résout un import
# relatif depuis le chemin réel, et un test relié par un lien verrait le fichier d’origine.
# Le mutateur épinglé exige un caractère après le point et manquait `from "."`, l’import
# du dossier courant ; ce motif le reconnaît aussi.
IMPORT_RELATIF = re.compile(r"""(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]""")

# Un mutant arrêté par son délai est rejoué une fois, avec un délai triplé : sous la charge
# habituelle, la recompilation d’une caisse peut dépasser le délai que le témoin a fixé.
REPRISE = 3

# Le premier test en échec d’une sortie de cargo test, de Vitest ou de la recette, puis
# l’erreur du compilateur quand le mutant ne compile pas.
MOTIFS = (
    (re.compile(r"^test (\S+) \.\.\. FAILED$", re.M), "test {}"),
    (re.compile(r"^ FAIL\s+(.+?)\s*$", re.M), "test {}"),
    (re.compile(r"^ÉCHEC\s+(.+?) — ", re.M), "recette {}"),
    (re.compile(r"^(error(?:\[E\d+\])?: .+?)\s*$", re.M), "compilation : {}"),
)


def cause(sortie):
    """Ce qui a tué le mutant, d’après la sortie de sa commande de test."""
    for motif, gabarit in MOTIFS:
        trouve = motif.search(sortie or "")
        if trouve:
            return gabarit.format(trouve.group(1)[:160])
    lignes = [ligne for ligne in (sortie or "").splitlines() if ligne.strip()]
    return f"sortie : {lignes[-1].strip()[:160]}" if lignes else "sans sortie"


class Coureur:
    """Le coureur du mutateur, qui retient sa dernière exécution pour le rapport."""

    def __init__(self, coureur):
        self.coureur = coureur
        self.verbose = coureur.verbose
        self.derniere = None

    def run(self, commande, dossier, delai):
        self.derniere = self.coureur.run(commande, dossier, delai)
        return self.derniere


def executeur(executer, traces):
    """Enveloppe l’exécution d’un site : rejoue un délai dépassé et garde la cause."""

    def executer_site(directory, site, root, relative, original, runner, command, cwd, timeout, file_key):
        coureur = Coureur(runner)
        arguments = (directory, site, root, relative, original, coureur, command, cwd)
        statut = executer(*arguments, timeout, file_key)
        rejoue = coureur.derniere is not None and coureur.derniere.timed_out
        if rejoue:
            statut = executer(*arguments, timeout * REPRISE, file_key)
        resultat = coureur.derniere
        if resultat is None:
            return statut
        if resultat.timed_out:
            traces[site.mutation_id] = f"arrêté deux fois par son délai, jusqu’à {timeout * REPRISE:.0f} s"
            return "delai"
        if statut == "killed":
            note = " (rejoué après un délai dépassé)" if rejoue else ""
            traces[site.mutation_id] = cause(resultat.output) + note
        return statut

    return executer_site


def commande_integration(chemin):
    if chemin.is_relative_to("server/tests"):
        return "cargo test --manifest-path server/Cargo.toml --locked -p webmail-server --tests -- --include-ignored"
    if chemin.as_posix() in {
        "server/acceptance/src/steps/decisions.rs",
        "server/acceptance/src/steps/departs.rs",
        "server/acceptance/src/steps/folders.rs",
        "server/acceptance/src/steps/lecture.rs",
        "server/acceptance/src/steps/navigation.rs",
        "server/acceptance/src/steps/pages.rs",
        "server/acceptance/src/steps/screener.rs",
    }:
        return (
            "cargo test --manifest-path server/Cargo.toml --locked -p pli-acceptance --lib"
            " && bash scripts/acceptation.sh"
        )
    return None


def verifier(resultat, source, revue, traces):
    # La position distingue deux opérateurs identiques sur une même ligne.
    # Une modification du fichier invalide sa revue, même à position égale.
    motifs = {}
    if hashlib.sha256(source).hexdigest() == revue.get("sha256"):
        motifs = revue["sites"]
    detectes = delais = equivalents = inconnus = 0
    for site in resultat.sites:
        statut = resultat.statuses.get(site.mutation_id)
        colonne = site.start - source.rfind(b"\n", 0, site.start)
        position = f"{site.line}:{colonne} {site.description}"
        detail = f"{resultat.path}:{position}"
        trace = traces.get(site.mutation_id)
        if statut == "killed":
            detectes += 1
            print(f"KILLED    {detail}" + (f" — {trace}" if trace else ""))
        elif statut == "delai":
            # Rejoué avec un délai triplé et encore arrêté : le mutant fait bloquer les tests.
            delais += 1
            print(f"DÉLAI     {detail} — {trace}")
        elif statut == "survived" and position in motifs:
            equivalents += 1
            print(f"ÉQUIVALENT {detail} — {motifs[position]}")
        else:
            inconnus += 1
            print(f"{(statut or 'sans résultat').upper()} {detail}")
    return detectes, delais, equivalents, inconnus


def main(chemins):
    # Le mutateur ne rapporte que les vingt dernières lignes d’un témoin en échec : sans
    # trace de pile, elles gardent le lieu et le message de la panique.
    os.environ["RUST_BACKTRACE"] = "0"
    racine = Path.cwd()
    options = Options(action="mutate", positionals=chemins)
    fichiers = select_files(options)
    commandes = {p: commande_integration(p.relative_to(racine)) for p in fichiers}
    ports = ("PLI_BENCH_IMAP_PORT", "PLI_BENCH_IMAPS_PORT", "PLI_BENCH_SMTPS_PORT",
             "PLI_APS_IMAPS_PORT", "PLI_APS_SMTPS_PORT")
    if any(commandes.values()) and not all(os.environ.get(p) for p in ports):
        os.execlp("bash", "bash", "bench/avec-greenmail.sh", sys.executable, "-u", __file__, *chemins)

    with Path(__file__).with_name("mutations-equivalentes.toml").open("rb") as fichier:
        revues = tomllib.load(fichier)
    for restaure in restore_backups(racine):
        print(f"Restauration après interruption : {restaure}", file=sys.stderr)
    # Le délai de chaque mutant vaut ce facteur fois la durée du témoin, et 2 s au moins.
    # Le réduire permet de provoquer des arrêts par délai pour vérifier leur rapport.
    facteur = float(os.environ.get("PLI_MUTATION_FACTEUR_DELAI", options.timeout_factor))
    runner = CommandRunner()
    temoins = {}
    traces = {}
    workers._execute = executeur(workers._execute, traces)
    workers._SPECIFIER = IMPORT_RELATIF
    detectes = delais = equivalents = inconnus = 0
    for chemin, commande in commandes.items():
        print(f"Mutation de {chemin.relative_to(racine)}", flush=True)
        resultat = mutate_file(
            chemin, racine, runner=runner, covered_lines=None, ignore_coverage=True,
            mutate_all=True, lines=None, test_command=commande, max_workers=1,
            timeout_factor=facteur, mutation_warning=options.mutation_warning,
            baselines=temoins,
        )
        if resultat.baseline_failed or resultat.skipped:
            print(resultat.baseline_message or resultat.skipped, file=sys.stderr)
            return 2
        tues, arretes, revus, autres = verifier(
            resultat, chemin.read_bytes(), revues.get(resultat.path, {}), traces
        )
        detectes += tues
        delais += arretes
        equivalents += revus
        inconnus += autres
    print(f"{detectes + delais + equivalents + inconnus} sites rejoués, {detectes} tués par un test, "
          f"{delais} arrêtés par leur délai, {equivalents} équivalents, {inconnus} non justifiés.")
    return 3 if inconnus else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
