"""Prépare trois conversations et relève leurs UID et étoiles directement dans GreenMail."""

import json
import re
import secrets
import sys

from rangement import creer, ouvrir
from screener import deliver
from seed import require_ok


def preparer():
    numero = secrets.randbelow(2**31)
    adresse = f"piles-{numero}@recette.test"
    deliver(adresse, ["Lettre A", "Lettre B", "Lettre C"])
    creer(adresse, "Atelier")
    with ouvrir(adresse) as boite:
        require_ok(boite.select("INBOX"))
        premier = require_ok(boite.uid("SEARCH", None, "ALL"))[0].split()[0]
        require_ok(boite.uid("STORE", premier, "+FLAGS", r"(\Flagged)"))
    return numero


def observer(adresse):
    lettres = []
    with ouvrir(adresse) as boite:
        for dossier in ["INBOX", "Atelier"]:
            require_ok(boite.select(dossier, readonly=True))
            uids = require_ok(boite.uid("SEARCH", None, "ALL"))[0].split()
            for uid in uids:
                ligne = require_ok(boite.uid("FETCH", uid, "(UID FLAGS)"))[0]
                flags = re.search(rb"FLAGS \(([^)]*)\)", ligne, re.I).group(1).lower().split()
                lettres.append([dossier, int(uid), rb"\flagged" in flags])
    return lettres


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    else:
        print(json.dumps(observer(sys.argv[1])))
