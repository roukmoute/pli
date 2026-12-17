"""Boîte jetable aux lettres datées pour le recyclage. `--preparer` la remplit avant toute
connexion, avec sa Corbeille, et affiche son adresse. `--bulletins <adresse>` y dépose
ensuite trois bulletins datés d’un expéditeur inconnu, à trier vers le Flux.
`--observer <adresse>` relève, en JSON, les objets de la Réception et de la Corbeille de la
messagerie.

Les dates partent d’aujourd’hui : le Flux recyclé après 30 jours, un contact après 90 et
son domaine après 30 laissent partir « Bulletin d’octobre » et « Ancien devis », et
gardent un bulletin récent, un bulletin exclu, le fil d’un contact plus patient que son
domaine et un vieux fil dont une réponse récente a remis l’horloge à zéro.
"""

import json
import sys
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from imaplib import Time2Internaldate
from uuid import uuid4

from archivage import lettres
from captures import creer, ouvrir
from seed import require_ok

BULLETIN = "Bulletin du quartier <bulletin@flux.test>"
NOA = "Noa Martin <noa@exemple.test>"
ZOE = "Zoé Müller <zoe@exemple.test>"
# Objet, expéditeur, âge en jours, et la lettre du fil à laquelle elle répond.
LETTRES = (
    ("Atelier de printemps", ZOE, 60, None),
    ("Ancien devis", NOA, 60, None),
    ("Le jardin partagé", NOA, 200, None),
    ("Re: Le jardin partagé", ZOE, 3, "Le jardin partagé"),
)
BULLETINS = (
    ("Bulletin d’octobre", BULLETIN, 100, None),
    ("Bulletin de septembre", BULLETIN, 120, None),
    ("Bulletin de la semaine", BULLETIN, 5, None),
)


def deposer(boite, adresse, lettres):
    maintenant = datetime.now(timezone.utc)
    identifiants = {}
    for objet, expediteur, age, parent in lettres:
        message = EmailMessage()
        message["From"] = expediteur
        message["To"] = adresse
        message["Subject"] = objet
        identifiants[objet] = f"<{uuid4().hex}@recette.test>"
        message["Message-ID"] = identifiants[objet]
        if parent:
            message["In-Reply-To"] = identifiants[parent]
            message["References"] = identifiants[parent]
        moment = maintenant - timedelta(days=age)
        message["Date"] = format_datetime(moment)
        message.set_content(f"{objet}.")
        arrivee = Time2Internaldate(moment.timestamp())
        require_ok(boite.append("INBOX", r"(\Seen)", arrivee, message.as_bytes()))


def preparer():
    adresse = creer("recyclage")
    with ouvrir(adresse) as boite:
        deposer(boite, adresse, LETTRES)
        require_ok(boite.create("Corbeille"))
        require_ok(boite.subscribe("Corbeille"))
    return adresse


def observer(adresse):
    with ouvrir(adresse) as boite:
        return {
            "reception": [objet for objet, _ in lettres(boite, "INBOX")],
            "corbeille": [objet for objet, _ in lettres(boite, "Corbeille")],
        }


if __name__ == "__main__":
    if sys.argv[1:] == ["--preparer"]:
        print(preparer())
    elif sys.argv[1] == "--bulletins":
        with ouvrir(sys.argv[2]) as boite:
            deposer(boite, sys.argv[2], BULLETINS)
    else:
        print(json.dumps(observer(sys.argv[2]), ensure_ascii=False))
