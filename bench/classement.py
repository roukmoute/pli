"""Prépare une boîte GreenMail de recette pour le Flux et les Justificatifs, y livre des
lettres d’une infolettre ou d’une caisse, ou relève sa boîte de réception."""

import json
import sys
from uuid import uuid4

from archivage import lettres
from rangement import ouvrir
from screener import deliver

EXPEDITEURS = {
    "infolettre": "La Gazette <lettre@recette.test>",
    "caisse": "La Caisse <caisse@recette.test>",
}


def preparer():
    adresse = f"classement-{uuid4().hex}@recette.test"
    deliver(adresse, ["Fil A"])
    return adresse


def observer(adresse):
    with ouvrir(adresse) as boite:
        releve = lettres(boite, "INBOX")
        return {
            "reception": [objet for objet, _ in releve],
            "lues": [objet for objet, lue in releve if lue],
        }


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    elif sys.argv[1] == "--livrer":
        deliver(sys.argv[3], sys.argv[4:], sender=EXPEDITEURS[sys.argv[2]])
    else:
        print(json.dumps(observer(sys.argv[1])))
