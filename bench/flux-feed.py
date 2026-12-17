"""Courrier de recette du Flux lu comme The Feed : des lettres d’information HTML longues de
La Gazette, dont l’image distante est servie par le témoin de la sonde, sur le port donné.

`corbeille <adresse>` dote la boîte d’une corbeille, avant toute connexion.
`lettre <adresse> <objet> <port>` livre une lettre à la boîte.
"""

import imaplib
import sys

from regles import envoyer, lettre
from screener import HOST, IMAPS, tls_client
from seed import require_ok

GAZETTE = "La Gazette <lettre@recette.test>"


def html(objet, port):
    nouvelles = "".join(
        f"<p>{objet} : nouvelle {rang} du quartier, avec ses dates et ses lieux.</p>"
        for rang in range(1, 31)
    )
    return (f'<html><body><h1 class="une">{objet}</h1>{nouvelles}'
            f'<img src="http://127.0.0.1:{port}/une.png" width="320" height="120" alt="Une">'
            "</body></html>")


def livrer(adresse, objet, port):
    message = lettre(adresse, GAZETTE, objet, f"{objet} : les nouvelles du quartier.")
    message.add_alternative(html(objet, port), subtype="html")
    envoyer(message)


def corbeille(adresse):
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as boite:
        boite.login(adresse, adresse)
        require_ok(boite.create("Corbeille"))
        require_ok(boite.subscribe("Corbeille"))


if __name__ == "__main__":
    if sys.argv[1:2] == ["corbeille"] and len(sys.argv) == 3:
        corbeille(sys.argv[2])
    elif len(sys.argv) == 5 and sys.argv[1] == "lettre":
        livrer(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    else:
        sys.exit("Usage : flux-feed.py corbeille <adresse> | lettre <adresse> <objet> <port>")
