"""Boîte jetable de trente lettres déjà lues, remplie avant toute connexion : la liste
défile. Affiche l’adresse de la boîte.
"""

import imaplib
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok


def preparer():
    adresse = creer("barre")
    depart = datetime(2026, 11, 1, 9, tzinfo=timezone.utc)
    with ouvrir(adresse) as boite:
        for rang in range(30):
            message = EmailMessage()
            message["From"] = "Noa <noa@recette.test>"
            message["To"] = adresse
            message["Subject"] = f"Bulletin {rang + 1:02}"
            message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
            moment = depart + timedelta(hours=rang)
            message["Date"] = format_datetime(moment)
            message.set_content(f"Nouvelles du quartier, numéro {rang + 1}.")
            arrivee = imaplib.Time2Internaldate(moment.timestamp())
            require_ok(boite.append("INBOX", r"(\Seen)", arrivee, message.as_bytes()))
    return adresse


if __name__ == "__main__":
    print(preparer())
