"""Boîte jetable de deux lettres déjà lues, remplie avant toute connexion. Affiche l’adresse
de la boîte.
"""

import imaplib
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok


def preparer():
    adresse = creer("lettre")
    with ouvrir(adresse) as boite:
        for jour, sujet in ((1, "Réunion de rentrée"), (2, "Fête des voisins")):
            message = EmailMessage()
            message["From"] = "Noa <noa@recette.test>"
            message["To"] = adresse
            message["Subject"] = sujet
            message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
            moment = datetime(2026, 12, jour, 9, tzinfo=timezone.utc)
            message["Date"] = format_datetime(moment)
            message.set_content(f"Programme : {sujet}.")
            arrivee = imaplib.Time2Internaldate(moment.timestamp())
            require_ok(boite.append("INBOX", r"(\Seen)", arrivee, message.as_bytes()))
    return adresse


if __name__ == "__main__":
    print(preparer())
