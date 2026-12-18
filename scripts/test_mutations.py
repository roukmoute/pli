"""Tests du rapport de mutation : la cause d’un mutant tué et le rejeu d’un délai dépassé.

À lancer avec l’environnement des outils : `scripts/qualite.sh mutation` le fait d’abord.
"""

from contextlib import redirect_stdout
import io
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from mutator import workers
from mutator.runner import CommandRunner

import mutations


def resultat(code=0, delai=False, sortie=""):
    return SimpleNamespace(code=code, timed_out=delai, output=sortie, seconds=1.0)


class CoureurFactice:
    """Rend les résultats prévus, dans l’ordre, et note le délai de chaque exécution."""

    verbose = False

    def __init__(self, *resultats):
        self.resultats = list(resultats)
        self.delais = []

    def run(self, commande, dossier, delai):
        self.delais.append(delai)
        return self.resultats.pop(0)


def executer(directory, site, root, relative, original, runner, command, cwd, timeout, file_key):
    """Comme le mutateur : tué si la commande échoue ou dépasse son délai."""
    r = runner.run(command, cwd, timeout)
    return "killed" if r.timed_out or r.code != 0 else "survived"


class Rejeu(unittest.TestCase):
    def lancer(self, *resultats, execution=executer, delai=10.0):
        coureur = CoureurFactice(*resultats)
        traces = {}
        site = SimpleNamespace(mutation_id="m1")
        envelope = mutations.executeur(execution, traces)
        statut = envelope(None, site, None, None, None, coureur, "test", None, delai, "f")
        return statut, traces.get("m1"), coureur.delais

    def test_un_test_en_echec_tue_le_mutant_et_se_nomme(self):
        self.assertEqual(
            self.lancer(resultat(101, sortie="test a::b ... FAILED\n")),
            ("killed", "test a::b", [10.0]),
        )

    def test_un_delai_depasse_est_rejoue_avec_un_delai_triple(self):
        self.assertEqual(
            self.lancer(resultat(124, True), resultat(1, sortie=" FAIL  src/x.test.ts > y\n")),
            ("killed", "test src/x.test.ts > y (rejoué après un délai dépassé)", [10.0, 30.0]),
        )

    def test_un_survivant_cache_par_un_delai_reste_un_survivant(self):
        self.assertEqual(self.lancer(resultat(124, True), resultat(0)), ("survived", None, [10.0, 30.0]))

    def test_deux_delais_depasses_se_signalent_a_part(self):
        self.assertEqual(
            self.lancer(resultat(124, True), resultat(124, True)),
            ("delai", "arrêté deux fois par son délai, jusqu’à 30 s", [10.0, 30.0]),
        )

    def test_un_delai_d_au_moins_dix_minutes_n_est_pas_rejoue(self):
        self.assertEqual(
            self.lancer(resultat(124, True), delai=600.0),
            ("delai", "arrêté par son délai de 600 s, trop long pour être rejoué", [600.0]),
        )
        self.assertEqual(
            self.lancer(resultat(124, True), resultat(124, True), delai=599.0),
            ("delai", "arrêté deux fois par son délai, jusqu’à 1797 s", [599.0, 1797.0]),
        )

    def test_un_site_que_le_mutateur_saute_garde_son_statut(self):
        def sauter(*arguments):
            return "survived"

        self.assertEqual(self.lancer(execution=sauter), ("survived", None, []))


class Temoin(unittest.TestCase):
    def muter(self, *resultats):
        appels = []

        def muter():
            appels.append(None)
            return resultats[len(appels) - 1]

        temoins = {("a",): (False, 1.0, "panique"), ("b",): (True, 2.0, "")}
        with redirect_stdout(io.StringIO()), mock.patch("sys.stderr", io.StringIO()):
            resultat = mutations.rejouer_un_temoin(muter, temoins)
        return resultat, len(appels), temoins

    def test_un_temoin_en_echec_est_oublie_puis_rejoue_une_fois(self):
        echec = SimpleNamespace(baseline_failed=True, baseline_message="Baseline failed")
        reussite = SimpleNamespace(baseline_failed=False)
        self.assertEqual(
            self.muter(echec, reussite), (reussite, 2, {("b",): (True, 2.0, "")})
        )

    def test_un_second_echec_arrete_la_part(self):
        echec = SimpleNamespace(baseline_failed=True, baseline_message="Baseline failed")
        self.assertEqual(self.muter(echec, echec)[:2], (echec, 2))

    def test_un_temoin_reussi_n_est_mute_qu_une_fois(self):
        reussite = SimpleNamespace(baseline_failed=False)
        self.assertEqual(
            self.muter(reussite),
            (reussite, 1, {("a",): (False, 1.0, "panique"), ("b",): (True, 2.0, "")}),
        )


class Cause(unittest.TestCase):
    def test_reconnait_cargo_vitest_la_recette_et_le_compilateur(self):
        self.assertEqual(mutations.cause("running 3 tests\ntest x::y ... FAILED\ntest z ... ok\n"), "test x::y")
        self.assertEqual(
            mutations.cause(" FAIL  src/a.test.tsx > ouvre la liste\n"), "test src/a.test.tsx > ouvre la liste"
        )
        self.assertEqual(
            mutations.cause("OK   Lire / Fermer\nÉCHEC   Lire / Ouvrir / exemple 1 — Attendu 1\n"),
            "recette Lire / Ouvrir / exemple 1",
        )
        self.assertEqual(
            mutations.cause("error[E0308]: mismatched types\nerror: could not compile\n"),
            "compilation : error[E0308]: mismatched types",
        )

    def test_retient_sinon_la_derniere_ligne(self):
        self.assertEqual(mutations.cause("premier\n  dernier  \n\n"), "sortie : dernier")
        self.assertEqual(mutations.cause(""), "sans sortie")
        self.assertEqual(mutations.cause(None), "sans sortie")


class Rapport(unittest.TestCase):
    def test_distingue_un_mutant_tue_d_un_mutant_arrete_par_son_delai(self):
        source = b"a\nb < c\n"
        sites = [
            SimpleNamespace(mutation_id=m, line=2, start=4, description=d)
            for m, d in (("tue", "< -> <="), ("bloque", "< -> >"), ("epingle", "< -> >="), ("seul", "< -> =="))
        ]
        statuts = {"tue": "killed", "bloque": "delai", "epingle": "survived", "seul": "survived"}
        sortie = SimpleNamespace(path="f.rs", sites=sites, statuses=statuts)
        revue = {"sha256": mutations.hashlib.sha256(source).hexdigest(), "sites": {"2:3 < -> >=": "même valeur"}}
        traces = {"tue": "test a::b", "bloque": "arrêté deux fois par son délai, jusqu’à 30 s"}
        tampon = io.StringIO()
        with redirect_stdout(tampon):
            comptes = mutations.verifier(sortie, source, revue, traces)
        self.assertEqual(comptes, (1, 1, 1, 1))
        self.assertEqual(
            tampon.getvalue().splitlines(),
            [
                "KILLED    f.rs:2:3 < -> <= — test a::b",
                "DÉLAI     f.rs:2:3 < -> > — arrêté deux fois par son délai, jusqu’à 30 s",
                "ÉQUIVALENT f.rs:2:3 < -> >= — même valeur",
                "SURVIVED f.rs:2:3 < -> ==",
            ],
        )


class Importeurs(unittest.TestCase):
    """Un test qui importe son dossier (`from "."`) doit être copié dans le travailleur."""

    def arbre(self, dossier):
        pgp = Path(dossier, "web/src/pgp")
        pgp.mkdir(parents=True)
        (pgp / "index.ts").write_text("export const un = 1;\n", encoding="utf-8")
        (pgp / "index.test.ts").write_text('import { un } from ".";\n', encoding="utf-8")
        (pgp / "outils").mkdir()
        (pgp / "outils/lien.ts").write_text('export { un } from "..";\n', encoding="utf-8")
        return Path(dossier)

    def test_reconnait_l_import_du_dossier_courant_et_parent(self):
        texte = 'import a from ".";\nimport b from "..";\nimport c from "./c";\nimport d from "d";\n'
        with mock.patch.object(workers, "_SPECIFIER", mutations.IMPORT_RELATIF):
            self.assertEqual(workers._specifiers(texte), [".", "..", "./c"])

    def test_copie_le_test_qui_importe_son_dossier(self):
        with tempfile.TemporaryDirectory() as dossier:
            racine = self.arbre(dossier)
            # Le motif d’origine voit `from ".."`, mais pas le test qui importe `from "."`.
            self.assertEqual(
                workers.importers_of(racine, "web/src/pgp/index.ts"), {"web/src/pgp/outils/lien.ts"}
            )
            with mock.patch.object(workers, "_SPECIFIER", mutations.IMPORT_RELATIF):
                self.assertEqual(
                    workers.importers_of(racine, "web/src/pgp/index.ts"),
                    {"web/src/pgp/index.test.ts", "web/src/pgp/outils/lien.ts"},
                )


class Instantane(unittest.TestCase):
    """Le contrôle porte sur une copie : le dépôt partagé n’est jamais réécrit."""

    def depot(self, dossier):
        depot = Path(dossier)
        git = lambda *a: subprocess.run(["git", *a], cwd=depot, check=True, capture_output=True)
        git("init", "-q")
        (depot / ".gitignore").write_text("ignore.txt\n", encoding="utf-8")
        (depot / "src").mkdir()
        (depot / "src/suivi.ts").write_text("un", encoding="utf-8")
        (depot / "src/efface.ts").write_text("deux", encoding="utf-8")
        git("add", ".")
        git("-c", "user.email=recette@exemple.test", "-c", "user.name=Recette", "commit", "-qm", "départ")
        (depot / "src/nouveau.ts").write_text("trois", encoding="utf-8")
        (depot / "ignore.txt").write_text("non", encoding="utf-8")
        (depot / "web/node_modules/paquet").mkdir(parents=True)
        (depot / "src/lien.ts").symlink_to(depot / "src/suivi.ts")
        return depot

    def test_copie_les_sources_suivies_et_nouvelles_a_leur_date(self):
        with tempfile.TemporaryDirectory() as dossier:
            depot = self.depot(dossier)
            copie = mutations.instantane(depot)
            self.assertEqual(copie, depot / "target/mutation-instantane")
            self.assertEqual((copie / "src/suivi.ts").read_text(encoding="utf-8"), "un")
            self.assertEqual((copie / "src/nouveau.ts").read_text(encoding="utf-8"), "trois")
            self.assertEqual(
                (copie / "src/suivi.ts").stat().st_mtime_ns, (depot / "src/suivi.ts").stat().st_mtime_ns
            )
            self.assertFalse((copie / "ignore.txt").exists())
            self.assertFalse((copie / "src/lien.ts").exists())
            self.assertEqual((copie / "web/node_modules").resolve(), (depot / "web/node_modules").resolve())
            # La copie ne se recopie pas elle-même à la synchronisation suivante.
            mutations.instantane(depot)
            self.assertFalse((copie / "target").exists())

    def test_une_ecriture_dans_la_copie_epargne_le_depot_et_la_suivante_reprend_le_depot(self):
        with tempfile.TemporaryDirectory() as dossier:
            depot = self.depot(dossier)
            copie = mutations.instantane(depot)
            # Le mutateur réécrit son fichier dans la copie, pendant qu’on modifie le dépôt.
            (copie / "src/suivi.ts").write_text("muté", encoding="utf-8")
            (depot / "src/suivi.ts").write_text("un, modifié pendant le contrôle", encoding="utf-8")
            (depot / "src/efface.ts").unlink()
            self.assertEqual(
                (depot / "src/suivi.ts").read_text(encoding="utf-8"), "un, modifié pendant le contrôle"
            )
            mutations.instantane(depot)
            self.assertEqual(
                (copie / "src/suivi.ts").read_text(encoding="utf-8"), "un, modifié pendant le contrôle"
            )
            self.assertFalse((copie / "src/efface.ts").exists())

class CommandeVitest(unittest.TestCase):
    def test_ne_rejoue_que_les_tests_lies_a_un_fichier_du_navigateur(self):
        self.assertEqual(
            mutations.commande_vitest(Path("web/src/courrier/Preferences.tsx")),
            "cd web && NODE_OPTIONS=--max-old-space-size=2048 node_modules/.bin/vitest related --run --passWithNoTests src/courrier/Preferences.tsx",
        )
        self.assertEqual(
            mutations.commande_vitest(Path("web/src/a b/c.test.ts")),
            "cd web && NODE_OPTIONS=--max-old-space-size=2048 node_modules/.bin/vitest related --run --passWithNoTests 'src/a b/c.test.ts'",
        )
        self.assertEqual(
            mutations.commande_vitest(Path("web/tests/preferences.ts")),
            "cd web && NODE_OPTIONS=--max-old-space-size=2048 node_modules/.bin/vitest related --run --passWithNoTests tests/preferences.ts",
        )

    def test_laisse_les_autres_fichiers_a_leur_commande(self):
        for chemin in ("server/src/lib.rs", "web/vite.config.ts", "web/src/styles/tokens.css", "bench/flux.mjs"):
            self.assertIsNone(mutations.commande_vitest(Path(chemin)), chemin)
        self.assertIsNone(mutations.commande_integration(Path("web/src/App.tsx")))


class ProfilsDuBanc(unittest.TestCase):
    PANNES = [Path("server/tests/pannes.rs")]
    RECETTE = [Path("server/acceptance/src/steps/departs.rs")]

    def test_ajoute_le_banc_de_pannes_aux_profils_demandes(self):
        for demandes, attendus in (
            (None, "pannes"),
            ("", "pannes"),
            ("federation", "federation,pannes"),
            ("federation,,dovecot", "federation,dovecot,pannes"),
            ("pannes,federation", "pannes,federation"),
        ):
            self.assertEqual(mutations.profils_du_banc(self.PANNES, demandes), attendus, demandes)

    def test_ajoute_dex_pour_la_recette_des_etapes(self):
        for chemins, demandes, attendus in (
            (self.RECETTE, None, "federation"),
            (self.RECETTE, "dovecot", "dovecot,federation"),
            (self.RECETTE, "federation", "federation"),
            (self.RECETTE + self.PANNES, None, "pannes,federation"),
            ([Path("server/src/lib.rs")], "dovecot", "dovecot"),
        ):
            self.assertEqual(mutations.profils_du_banc(chemins, demandes), attendus, (chemins, demandes))


class CommandeRust(unittest.TestCase):
    TOUT = "cargo test --manifest-path server/Cargo.toml --locked"

    def test_rejoue_d_abord_les_tests_du_module_puis_toute_la_suite(self):
        for chemin, module in (
            ("server/src/preferences/stockage.rs", "preferences"),
            ("server/src/preferences/mod.rs", "preferences"),
            ("server/src/admin/tests/preferences.rs", "admin"),
            ("server/src/horloge.rs", "horloge"),
        ):
            self.assertEqual(
                mutations.commande_rust(Path(chemin)),
                f"{self.TOUT} --lib -- {module}:: && {self.TOUT}",
                chemin,
            )

    def test_laisse_la_racine_et_les_autres_fichiers_a_leur_commande(self):
        for chemin in (
            "server/src/lib.rs",
            "server/src/main.rs",
            "server/tests/greenmail.rs",
            "server/acceptance/src/steps/pages.rs",
            "server/migrations/001/up.sql",
            "web/src/App.tsx",
        ):
            self.assertIsNone(mutations.commande_rust(Path(chemin)), chemin)


class SortieIllisible(unittest.TestCase):
    """Un test peut écrire un caractère coupé : la part continue, avec une sortie lisible."""

    def test_rejoue_une_sortie_qui_n_est_pas_de_l_utf8(self):
        commande = [sys.executable, "-c", "import sys; sys.stdout.buffer.write(b'caf\\xc3(')"]
        sortie = mutations.SortieTolerante(CommandRunner()).run(commande, Path.cwd(), 30)
        self.assertEqual((sortie.code, sortie.timed_out, sortie.output), (0, False, "caf\ufffd("))

    def test_garde_la_sortie_lisible_du_coureur(self):
        commande = [sys.executable, "-c", "print('café')"]
        sortie = mutations.SortieTolerante(CommandRunner()).run(commande, Path.cwd(), 30)
        self.assertEqual((sortie.code, sortie.output), (0, "café\n"))

    def test_arrete_une_commande_rejouee_au_dela_de_son_delai(self):
        commande = [sys.executable, "-c", "import time; time.sleep(30)"]
        sortie = mutations.rejouer_sans_decoder(commande, Path.cwd(), 0.5)
        self.assertEqual((sortie.code, sortie.timed_out), (124, True))


if __name__ == "__main__":
    unittest.main()
