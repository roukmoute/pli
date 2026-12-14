"""Tests du rapport de mutation : la cause d’un mutant tué et le rejeu d’un délai dépassé.

À lancer avec l’environnement des outils : `scripts/qualite.sh mutation` le fait d’abord.
"""

from contextlib import redirect_stdout
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from mutator import workers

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
    def lancer(self, *resultats, execution=executer):
        coureur = CoureurFactice(*resultats)
        traces = {}
        site = SimpleNamespace(mutation_id="m1")
        envelope = mutations.executeur(execution, traces)
        statut = envelope(None, site, None, None, None, coureur, "test", None, 10.0, "f")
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

    def test_un_site_que_le_mutateur_saute_garde_son_statut(self):
        def sauter(*arguments):
            return "survived"

        self.assertEqual(self.lancer(execution=sauter), ("survived", None, []))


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


if __name__ == "__main__":
    unittest.main()
