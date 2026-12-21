"""Commandes du jalon Lecture, réservées au banc GreenMail isolé."""

import asyncio
import imaplib
import os
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
from screener import HOST, deliver, serve
from seed import populate, require_ok


ALICE = "alice@recette.test"
LISTE = re.compile(rb'^\((?P<attributs>[^)]*)\) (?:"[^"]*"|NIL) "?(?P<nom>[^"]*)"?$')


def remettre_alice():
    """Rend à Alice le jeu de base : chaque parcours trouve sa boîte comme le premier."""
    port = int(os.environ["PLI_BENCH_IMAP_PORT"])
    with imaplib.IMAP4(HOST, port, timeout=30) as boite:
        boite.login(ALICE, "alice-test")
        noms = [LISTE.match(ligne)["nom"].decode() for ligne in require_ok(boite.list())]
        # Les sous-dossiers d’abord : un dossier parent se supprime vide.
        for nom in sorted(noms, key=len, reverse=True):
            if nom.upper() != "INBOX":
                require_ok(boite.delete(f'"{nom}"'))
        total = int(require_ok(boite.select("INBOX"))[0])
        if total:
            require_ok(boite.store("1:*", "+FLAGS", r"(\Deleted)"))
            require_ok(boite.expunge())
    populate(port, 20, 42)


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "historique":
        # Le jeu de base compte vingt messages. Le proxy suspend la requête du 51e,
        # après le premier lot de 50, jusqu’au redémarrage du service testé. Le courrier
        # qu’un parcours précédent a livré, rangé ou envoyé ne doit pas déplacer ce 51e.
        remettre_alice()
        anciens = [f"Bulletin de la bibliothèque {n:02}" for n in range(1, 32)]
        asyncio.run(serve(Path(sys.argv[2]), pages=True, address=ALICE, subjects=anciens))
    elif action == "correspondant":
        deliver(ALICE, ["Les épreuves sont prêtes", "Re: Les épreuves sont prêtes"],
                sender="La Relieuse <reliure@recette.test>", thread=True)
    elif action == "tri-reuni":
        for adresse in (ALICE, "bob@recette.test", "carol@recette.test"):
            deliver(adresse, ["Nouvelle rencontre"], sender="Rencontre <rencontre@recette.test>")
    elif action == "prospection":
        deliver(ALICE, ["Offre de démonstration"], sender="Prospection <prospection@recette.test>")
    else:
        raise SystemExit("Commande du banc inconnue.")
