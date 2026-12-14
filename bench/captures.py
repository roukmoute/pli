"""Boîtes jetables de la recette visuelle (`make captures`).

`vide` crée une boîte sans aucune lettre et affiche son adresse.
`remplie` crée une boîte, la remplit avant toute connexion du jeu de base du banc (fils,
réponse dans un fil déjà lu, lettre d’information, reçu et PDF, pièces) et de ses dossiers,
puis affiche son adresse. Ces lettres, antérieures au repère, restent en Réception.
`expediteur <adresse>` y fait écrire un nouvel expéditeur, que le tri retient.
La boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
"""

import imaplib
import socket
import sys
import time
from uuid import uuid4

from regles import envoyer, lettre
from screener import HOST, IMAPS, tls_client
from seed import messages, require_ok

DOSSIERS = ("Atelier", "Archives")


def ouvrir(adresse):
    boite = imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=30)
    boite.socket().setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    boite.login(adresse, adresse)
    return boite


def creer(prefixe):
    """GreenMail crée le compte à sa première lettre : la boîte la reçoit puis la jette."""
    adresse = f"{prefixe}-{uuid4().hex}@recette.test"
    envoyer(lettre(adresse, "Accueil <accueil@recette.test>", "Ouverture", "La boîte existe."))
    fin = time.monotonic() + 15
    while True:
        try:
            with ouvrir(adresse) as boite:
                if int(require_ok(boite.select("INBOX"))[0]):
                    require_ok(boite.store("1:*", "+FLAGS", r"(\Deleted)"))
                    require_ok(boite.expunge())
                    return adresse
        except imaplib.IMAP4.error:
            pass
        if time.monotonic() > fin:
            raise RuntimeError(f"La boîte {adresse} n’a pas reçu sa première lettre.")
        time.sleep(0.2)


def remplie():
    adresse = creer("captures")
    with ouvrir(adresse) as boite:
        for dossier in DOSSIERS:
            require_ok(boite.create(dossier))
            require_ok(boite.subscribe(dossier))
        for date, vue, brut in messages(20, 42):
            brut = brut.replace(b"alice@recette.test", adresse.encode())
            require_ok(boite.append("INBOX", r"(\Seen)" if vue else None, date, brut))
    return adresse


if __name__ == "__main__":
    if sys.argv[1:] == ["vide"]:
        print(creer("captures-vide"))
    elif sys.argv[1:] == ["remplie"]:
        print(remplie())
    elif len(sys.argv) == 3 and sys.argv[1] == "expediteur":
        auteur = f"atelier-{uuid4().hex[:8]}@exemple.test"
        envoyer(lettre(sys.argv[2], f"Atelier du jeudi <{auteur}>", "Ouverture de l’atelier", "Nous ouvrons jeudi."))
        print(auteur)
    else:
        sys.exit("Usage : captures.py vide | remplie | expediteur <adresse>")
