"""Boîte jetable dont trois lettres contiennent « tondeuse », remplie avant toute connexion.

- « Tondeuse à prêter » : le mot dans l’objet ;
- « Jardin partagé » : le mot dès la première ligne, donc dans l’extrait ;
- « Compte rendu » : le mot loin dans le texte, hors de l’extrait ;
- « Vide-grenier » : sans le mot.
Affiche l’adresse de la boîte.
"""

import imaplib
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok

LONGUE = "Ordre du jour de la réunion du comité de quartier. " * 12


def deposer(boite, sujet, texte, jour, *, lue=True):
    message = EmailMessage()
    message["From"] = "Noa <noa@recette.test>"
    message["To"] = "voisins@recette.test"
    message["Subject"] = sujet
    message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
    moment = datetime(2026, 12, jour, 9, tzinfo=timezone.utc)
    message["Date"] = format_datetime(moment)
    message.set_content(texte)
    arrivee = imaplib.Time2Internaldate(moment.timestamp())
    require_ok(boite.append("INBOX", r"(\Seen)" if lue else "()", arrivee, message.as_bytes()))


def preparer():
    adresse = creer("recherche")
    with ouvrir(adresse) as boite:
        deposer(boite, "Tondeuse à prêter", "Qui en a besoin ce week-end ?", 1)
        deposer(boite, "Jardin partagé", "La tondeuse est rangée dans l’abri.", 2)
        deposer(boite, "Compte rendu", LONGUE + "Pensez à rendre la tondeuse.", 3, lue=False)
        deposer(boite, "Vide-grenier", "Rendez-vous dimanche.", 4)
    return adresse


if __name__ == "__main__":
    print(preparer())
