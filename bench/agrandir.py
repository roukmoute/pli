"""Prépare une boîte GreenMail de recette qui a reçu une lettre à laquelle répondre
et la lettre d’un autre fil. Relève aussi les lettres de son dossier Brouillons."""

import json
import sys

from brouillons import observer
from reponses import preparer as preparer_reponse
from screener import deliver


def preparer():
    adresse = preparer_reponse()
    deliver(adresse, ["Autre fil"])
    return adresse


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    else:
        print(json.dumps(observer(sys.argv[1])))
