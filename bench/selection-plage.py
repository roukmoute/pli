"""Boîte jetable de cinq lettres déjà lues, remplie avant toute connexion.

Les lettres arrivent un jour après l’autre, du 1er au 5 décembre 2026 : la liste les
montre dans l’ordre inverse. Affiche l’adresse de la boîte.
"""

import imaplib
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok

OBJETS = ("Atelier vélo", "Bourse aux livres", "Chorale", "Danse", "Échecs")


def deposer(boite, sujet, jour):
    message = EmailMessage()
    message["From"] = "Noa <noa@recette.test>"
    message["To"] = "voisins@recette.test"
    message["Subject"] = sujet
    message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
    moment = datetime(2026, 12, jour, 9, tzinfo=timezone.utc)
    message["Date"] = format_datetime(moment)
    message.set_content(f"Programme : {sujet}.")
    arrivee = imaplib.Time2Internaldate(moment.timestamp())
    require_ok(boite.append("INBOX", r"(\Seen)", arrivee, message.as_bytes()))


def preparer():
    adresse = creer("selection")
    with ouvrir(adresse) as boite:
        for jour, sujet in enumerate(OBJETS, start=1):
            deposer(boite, sujet, jour)
    return adresse


if __name__ == "__main__":
    print(preparer())
