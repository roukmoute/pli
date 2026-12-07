"""Prépare une boîte GreenMail de recette dotée d’une corbeille, puis relève ses lettres."""

import imaplib
import json
import sys
from uuid import uuid4

from archivage import lettres
from screener import HOST, IMAPS, deliver, tls_client
from seed import require_ok


def preparer(fil=False):
    adresse = f"corbeille-{uuid4().hex}@recette.test"
    if fil:
        # Une seule conversation : chaque lettre répond à la précédente.
        deliver(adresse, ["Premier courrier", "Courrier du milieu", "Dernier courrier"], thread=True)
    else:
        deliver(adresse, ["Fil A", "Fil B", "Fil C", "Fil D"])
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as boite:
        boite.login(adresse, adresse)
        require_ok(boite.create("Corbeille"))
        require_ok(boite.subscribe("Corbeille"))
    return adresse


def observer(adresse):
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as boite:
        boite.login(adresse, adresse)
        return {
            "reception": [objet for objet, _ in lettres(boite, "INBOX")],
            "corbeille": [objet for objet, _ in lettres(boite, "Corbeille")],
        }


if __name__ == "__main__":
    if sys.argv[1:] == ["--preparer"]:
        print(preparer())
    elif sys.argv[1:] == ["--preparer-fil"]:
        print(preparer(fil=True))
    else:
        print(json.dumps(observer(sys.argv[1])))
