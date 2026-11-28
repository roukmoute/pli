"""Prépare une boîte GreenMail de recette avec un dossier personnel et des indésirables,
relève ses dossiers et leurs lettres, ou y livre la lettre d’un nouvel expéditeur."""

import base64
import json
import re
import sys
from uuid import uuid4

from archivage import lettres
from rangement import creer, ouvrir
from screener import deliver
from seed import require_ok

DEMARCHEUR = "Démarcheur <demarcheur@recette.test>"


def preparer():
    adresse = f"dossiers-{uuid4().hex}@recette.test"
    deliver(adresse, ["Fil A", "Fil B", "Fil C"])
    creer(adresse, "Atelier", "Spam")
    return adresse


def lisible(nom):
    """Nom de dossier décodé de l’UTF-7 modifié d’IMAP (RFC 3501)."""

    def lettres_codees(code):
        if not code.group(1):
            return "&"
        octets = code.group(1).replace(",", "/")
        return base64.b64decode(octets + "=" * (-len(octets) % 4)).decode("utf-16-be")

    return re.sub(r"&([^-]*)-", lettres_codees, nom)


def observer(adresse):
    with ouvrir(adresse) as boite:
        noms = [
            lisible(re.match(rb'\(.*?\) "." "?(.*?)"?$', ligne).group(1).decode())
            for ligne in require_ok(boite.list())
        ]
        return {
            "dossiers": sorted(noms),
            "reception": [objet for objet, _ in lettres(boite, "INBOX")],
            "indesirables": [objet for objet, _ in lettres(boite, "Spam")],
        }


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    elif sys.argv[1] == "--livrer":
        deliver(sys.argv[2], ["Offre"], sender=DEMARCHEUR)
    else:
        print(json.dumps(observer(sys.argv[1])))
