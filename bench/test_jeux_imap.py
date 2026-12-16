from unittest import TestCase
from unittest.mock import patch

import jeux_imap
from jeux_imap import DELAI_NORMAL, DELAI_PATIENT, lecture, message_id_lu, resume


class LectureDuDernierEnTeteTest(TestCase):
    def test_lit_l_identifiant_dans_la_reponse_du_fetch(self):
        reponse = [(b"100000 (BODY[HEADER.FIELDS (MESSAGE-ID)] {40}",
                    b"Message-ID: <pli-42-100000@recette.test>\r\n\r\n"), b")"]
        self.assertEqual(message_id_lu(reponse), "<pli-42-100000@recette.test>")
        self.assertIsNone(message_id_lu([b")"]))

    def test_la_lecture_dans_le_delai_normal_garde_sa_duree(self):
        with patch.object(jeux_imap, "lire_dernier", return_value=(0.0125, "<m@x>")) as lire:
            mesure = lecture(4143, 10, "<m@x>")
        lire.assert_called_once_with(4143, 10, DELAI_NORMAL)
        self.assertEqual(mesure, {"delai_normal_s": 30, "dans_le_delai": True, "duree_s": 0.013})

    def test_un_delai_depasse_mesure_la_duree_reelle_sans_limite_pratique(self):
        appels = [TimeoutError(), (253.4567, "<m@x>")]

        def lire(port, numero, delai):
            issue = appels.pop(0)
            if isinstance(issue, Exception):
                raise issue
            return issue

        with patch.object(jeux_imap, "lire_dernier", side_effect=lire) as lire_dernier:
            mesure = lecture(4143, 10, "<m@x>")
        self.assertEqual([appel.args[2] for appel in lire_dernier.call_args_list],
                         [DELAI_NORMAL, DELAI_PATIENT])
        self.assertEqual(mesure, {"delai_normal_s": 30, "dans_le_delai": False,
                                  "duree_s": 253.457})

    def test_refuse_un_autre_message_que_le_dernier(self):
        with patch.object(jeux_imap, "lire_dernier", return_value=(0.01, "<autre@x>")):
            with self.assertRaisesRegex(RuntimeError, "<autre@x>, <m@x> attendu"):
                lecture(4143, 10, "<m@x>")

    def test_le_resume_dit_si_la_lecture_tient_dans_le_delai(self):
        resultat = {"serveur": "dovecot", "jeu": "100k", "peuplement_s": 812.3,
                    "comptage_s": 0.041, "lecture": {"duree_s": 0.002, "dans_le_delai": True}}
        self.assertEqual(resume(resultat), "dovecot 100k : peuplement 812.3 s, comptage 0.041 s, "
                                           "lecture 0.002 s (dans le délai)")
        resultat["lecture"]["dans_le_delai"] = False
        self.assertTrue(resume(resultat).endswith("(hors délai)"))


class IsolementTest(TestCase):
    def test_chaque_mesure_a_son_projet_et_ses_ports_sans_dex(self):
        with patch.dict(jeux_imap.os.environ, {"COMPOSE_PROFILES": "federation"}, clear=True):
            jeux_imap.isoler()
            environ = dict(jeux_imap.os.environ)
        self.assertNotIn("COMPOSE_PROFILES", environ)
        self.assertEqual(environ["COMPOSE_PROJECT_NAME"], f"pli-jeux-{jeux_imap.os.getpid()}")
        self.assertEqual({environ[v] for v in environ if v.startswith("PLI_BENCH_")}, {"0"})
        self.assertIn("PLI_BENCH_DOVECOT_PORT", environ)

    def test_garde_le_projet_et_les_ports_choisis(self):
        choix = {"COMPOSE_PROJECT_NAME": "pli-essai", "PLI_BENCH_DOVECOT_PORT": "4144"}
        with patch.dict(jeux_imap.os.environ, choix, clear=True):
            jeux_imap.isoler()
            environ = dict(jeux_imap.os.environ)
        self.assertEqual(environ["COMPOSE_PROJECT_NAME"], "pli-essai")
        self.assertEqual(environ["PLI_BENCH_DOVECOT_PORT"], "4144")
