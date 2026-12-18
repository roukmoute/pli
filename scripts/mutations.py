"""Rejoue les sites avec le mutateur épinglé et vérifie chaque survivant."""

import hashlib
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import sys
import time
import tomllib

from mutator import workers
from mutator.cli import Options, select_files
from mutator.engine import mutate_file, restore_backups
from mutator.runner import CommandResult, CommandRunner

# Les importeurs d’un module muté sont copiés dans le travailleur : Vite résout un import
# relatif depuis le chemin réel, et un test relié par un lien verrait le fichier d’origine.
# Le mutateur épinglé exige un caractère après le point et manquait `from "."`, l’import
# du dossier courant ; ce motif le reconnaît aussi.
IMPORT_RELATIF = re.compile(r"""(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]""")

# Un mutant arrêté par son délai est rejoué une fois, avec un délai triplé : sous la charge
# habituelle, la recompilation d’une caisse peut dépasser le délai que le témoin a fixé.
REPRISE = 3
# Un délai de dix minutes ou plus vaut déjà dix fois un long témoin, recompilation
# comprise : le mutant qui le dépasse fait bloquer les tests. Le rejouer coûterait le
# triple, et une nuit de mutation perdait ainsi plus de deux heures par mutant bloqué.
SANS_REPRISE_DES = 600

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


def rejouer_sans_decoder(commande, dossier, delai):
    """Exécute la commande comme le coureur du mutateur, en remplaçant les octets illisibles."""
    debut = time.monotonic()
    processus = subprocess.Popen(
        commande,
        cwd=dossier,
        shell=isinstance(commande, str),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        text=True,
        errors="replace",
    )
    try:
        sortie, _ = processus.communicate(timeout=delai)
        code, arretee = processus.returncode, False
    except subprocess.TimeoutExpired:
        os.killpg(processus.pid, signal.SIGKILL)
        sortie, _ = processus.communicate()
        code, arretee = 124, True
    return CommandResult(
        code=code, timed_out=arretee, seconds=time.monotonic() - debut, output=sortie or ""
    )


class SortieTolerante:
    """Le coureur du mutateur, qui accepte une sortie de test qui n’est pas de l’UTF-8.

    Le coureur épinglé décode strictement cette sortie : un caractère coupé dans celle
    d’un test arrêtait toute la part. La commande est alors rejouée, ses octets illisibles
    remplacés.
    """

    def __init__(self, coureur):
        self.coureur = coureur
        self.verbose = coureur.verbose

    def run(self, commande, dossier, delai):
        try:
            return self.coureur.run(commande, dossier, delai)
        except UnicodeDecodeError:
            return rejouer_sans_decoder(commande, dossier, delai)


def executeur(executer, traces):
    """Enveloppe l’exécution d’un site : rejoue un court délai dépassé et garde la cause."""

    def executer_site(directory, site, root, relative, original, runner, command, cwd, timeout, file_key):
        coureur = Coureur(runner)
        arguments = (directory, site, root, relative, original, coureur, command, cwd)
        statut = executer(*arguments, timeout, file_key)
        depasse = coureur.derniere is not None and coureur.derniere.timed_out
        rejoue = depasse and timeout < SANS_REPRISE_DES
        if rejoue:
            statut = executer(*arguments, timeout * REPRISE, file_key)
        resultat = coureur.derniere
        if resultat is None:
            return statut
        if resultat.timed_out:
            traces[site.mutation_id] = (
                f"arrêté deux fois par son délai, jusqu’à {timeout * REPRISE:.0f} s"
                if rejoue
                else f"arrêté par son délai de {timeout:.0f} s, trop long pour être rejoué"
            )
            return "delai"
        if statut == "killed":
            note = " (rejoué après un délai dépassé)" if rejoue else ""
            traces[site.mutation_id] = cause(resultat.output) + note
        return statut

    return executer_site


# Seuls les tests qui importent un fichier, même indirectement, peuvent tuer son mutant :
# Vitest les trouve (`vitest related`), sans relancer toute la suite du navigateur. Un
# fichier de test se rejoue lui-même. Une configuration, que les tests n’importent pas,
# garde la suite entière.
EXTENSIONS_WEB = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"}

# Un mutant qui fait lire des pages sans fin remplit le tas de Vitest, et l’historique
# des fonctions simulées avec lui. Sans plafond, deux mutants de fenetre.ts épuisaient la
# mémoire de la machine de CI, que GitHub arrêtait avec toute sa part. Chaque processus
# de Vitest s’arrête désormais seul à 2 Gio, et le mutant est tué.
TAS_VITEST = "NODE_OPTIONS=--max-old-space-size=2048"


def commande_vitest(chemin):
    sources = chemin.is_relative_to("web/src") or chemin.is_relative_to("web/tests")
    if not sources or chemin.suffix not in EXTENSIONS_WEB:
        return None
    cible = shlex.quote(chemin.relative_to("web").as_posix())
    return f"cd web && {TAS_VITEST} node_modules/.bin/vitest related --run --passWithNoTests {cible}"


# Un mutant du service tombe le plus souvent sous les tests de son propre module : ils
# tournent d’abord, sans compiler le binaire ni les tests d’intégration, ni rejouer les
# autres tests de la bibliothèque. Un mutant qu’ils laissent passer affronte ensuite
# `cargo test` en entier : le verdict reste celui de toute la suite.
CARGO = "cargo test --manifest-path server/Cargo.toml --locked"


def commande_rust(chemin):
    if not chemin.is_relative_to("server/src") or chemin.suffix != ".rs":
        return None
    module = chemin.relative_to("server/src").with_suffix("").parts[0]
    if module in {"lib", "main"}:
        return None
    return f"{CARGO} --lib -- {shlex.quote(module + '::')} && {CARGO}"


def profils_du_banc(chemins, profils):
    """Profils Compose demandés, plus ceux dont les tests de ces chemins ont besoin."""
    demandes = [profil for profil in (profils or "").split(",") if profil]
    besoins = []
    if any(chemin.is_relative_to("server/tests") for chemin in chemins):
        # Les tests du banc comptent ceux des pannes : Toxiproxy et le petit disque.
        besoins.append("pannes")
    if any("acceptation.sh" in (commande_integration(chemin) or "") for chemin in chemins):
        # La recette vérifie la connexion fédérée avec Dex, démarré à côté de GreenMail.
        besoins.append("federation")
    return ",".join([*demandes, *(besoin for besoin in besoins if besoin not in demandes)])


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


# Les dépendances installées se relient dans la copie : elles ne changent pas pendant le
# contrôle. Les copies gardent la date de leur original, si bien que `make` n’y relance pas
# `npm ci`, qui viderait le dossier relié.
DEPENDANCES = ("web/node_modules", "e2e/node_modules")


def instantane(depot):
    """Copie de travail du contrôle : les sources suivies et nouvelles, à leur état du départ.

    Le mutateur réécrit en fin d’analyse le fichier qu’il a muté. Dans cette copie, une
    modification faite pendant le contrôle reste intacte dans l’arbre partagé, même si le
    contrôle échoue. La copie demeure d’un contrôle à l’autre, pour ne recopier que ce qui
    a changé.
    """
    copie = depot / "target/mutation-instantane"
    liste = subprocess.run(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        cwd=depot, capture_output=True, check=True,
    ).stdout.decode()
    fichiers = {
        f for f in liste.split("\0")
        if f and not f.startswith((".outils/", "target/"))
        and (depot / f).is_file() and not (depot / f).is_symlink()
    }
    manifeste = copie / ".instantane"
    anciens = set(manifeste.read_text().split("\0")) - {""} if manifeste.exists() else set()
    for f in anciens - fichiers:
        (copie / f).unlink(missing_ok=True)
    for f in fichiers:
        source, cible = depot / f, copie / f
        if cible.exists() and _identiques(source, cible):
            continue
        cible.parent.mkdir(parents=True, exist_ok=True)
        cible.unlink(missing_ok=True)
        shutil.copy2(source, cible)
    for dependance in DEPENDANCES:
        lien, reel = copie / dependance, (depot / dependance).resolve()
        if reel.is_dir() and not (lien.is_symlink() and lien.resolve() == reel):
            lien.parent.mkdir(parents=True, exist_ok=True)
            lien.unlink(missing_ok=True)
            lien.symlink_to(reel)
    manifeste.write_text("\0".join(sorted(fichiers)))
    return copie


def _identiques(source, cible):
    a, b = source.stat(), cible.stat()
    return a.st_size == b.st_size and a.st_mtime_ns == b.st_mtime_ns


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


def rejouer_un_temoin(muter, temoins):
    """Mute un fichier, et rejoue une fois son témoin s’il échoue.

    Le témoin passe toute la suite de la caisse ou de la recette, une fois par commande puis
    sur la copie de chaque fichier : un seul test instable, ou la charge, arrêtait toute la
    part. Le témoin en échec est oublié pour être rejoué ; un second échec arrête la part.
    """
    resultat = muter()
    if not resultat.baseline_failed:
        return resultat
    print(resultat.baseline_message, file=sys.stderr)
    print("Témoin en échec : rejoué une fois.", flush=True)
    for cle in [cle for cle, (reussi, *_) in temoins.items() if not reussi]:
        del temoins[cle]
    return muter()


def main(chemins):
    # Le mutateur ne rapporte que les vingt dernières lignes d’un témoin en échec : sans
    # trace de pile, elles gardent le lieu et le message de la panique.
    os.environ["RUST_BACKTRACE"] = "0"
    depot = Path.cwd()
    options = Options(action="mutate", positionals=chemins)
    relatifs = [p.relative_to(depot) for p in select_files(options)]
    ports = ("PLI_BENCH_IMAP_PORT", "PLI_BENCH_IMAPS_PORT", "PLI_BENCH_SMTPS_PORT",
             "PLI_APS_IMAPS_PORT", "PLI_APS_SMTPS_PORT")
    if any(map(commande_integration, relatifs)) and not all(os.environ.get(p) for p in ports):
        os.environ["COMPOSE_PROFILES"] = profils_du_banc(relatifs, os.environ.get("COMPOSE_PROFILES"))
        os.execlp("bash", "bash", "bench/avec-greenmail.sh", sys.executable, "-u", __file__, *chemins)

    # Le contrôle porte sur une copie : les chemins rapportés restent ceux du dépôt.
    racine = instantane(depot)
    os.chdir(racine)
    os.environ["PLI_MUTATION_WEB"] = str(racine / "web")
    commandes = {
        racine / p: commande_integration(p) or commande_vitest(p) or commande_rust(p)
        for p in relatifs
    }

    with (depot / "scripts/mutations-equivalentes.toml").open("rb") as fichier:
        revues = tomllib.load(fichier)
    for restaure in restore_backups(racine):
        print(f"Restauration après interruption : {restaure}", file=sys.stderr)
    # Le délai de chaque mutant vaut ce facteur fois la durée du témoin, et 2 s au moins.
    # Le réduire permet de provoquer des arrêts par délai pour vérifier leur rapport.
    facteur = float(os.environ.get("PLI_MUTATION_FACTEUR_DELAI", options.timeout_factor))
    runner = SortieTolerante(CommandRunner())
    temoins = {}
    traces = {}
    workers._execute = executeur(workers._execute, traces)
    workers._SPECIFIER = IMPORT_RELATIF
    detectes = delais = equivalents = inconnus = 0
    for chemin, commande in commandes.items():
        print(f"Mutation de {chemin.relative_to(racine)}", flush=True)
        resultat = rejouer_un_temoin(
            lambda: mutate_file(
                chemin, racine, runner=runner, covered_lines=None, ignore_coverage=True,
                mutate_all=True, lines=None, test_command=commande, max_workers=1,
                timeout_factor=facteur, mutation_warning=options.mutation_warning,
                baselines=temoins,
            ),
            temoins,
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
