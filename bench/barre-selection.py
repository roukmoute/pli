"""Boîte jetable de lettres déjà lues, remplie avant toute connexion : la liste
défile. Affiche l’adresse de la boîte.
"""

import imaplib
import sys
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok


def preparer(nombre=30, conversation=False):
    adresse = creer("barre")
    depart = datetime(2026, 11, 1, 9, tzinfo=timezone.utc)
    with ouvrir(adresse) as boite:
        if nombre > 30 or conversation:
            for dossier in ("Archives", "Corbeille", "Atelier"):
                require_ok(boite.create(dossier))
                require_ok(boite.subscribe(dossier))
        racine = f"<{uuid4().hex}@recette.test>"
        for rang in range(nombre):
            message = EmailMessage()
            message["From"] = "Noa <noa@recette.test>"
            message["To"] = adresse
            message["Subject"] = f"Bulletin {rang + 1:02}"
            message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
            moment = depart + timedelta(hours=rang)
            message["Date"] = format_datetime(moment)
            message.set_content(f"Nouvelles du quartier, numéro {rang + 1}.")
            if conversation and rang < 5:
                message.replace_header("Subject", "Rencontre")
                if rang:
                    message["In-Reply-To"] = racine
                    message["References"] = racine
                else:
                    message.replace_header("Message-ID", racine)
                message.set_content("Ciel azur" if rang in (0, 3) else "Merci")
            arrivee = imaplib.Time2Internaldate(moment.timestamp())
            require_ok(boite.append("INBOX", r"(\Seen)", arrivee, message.as_bytes()))
    return adresse


if __name__ == "__main__":
    if sys.argv[1:] == ["--conversation"]:
        print(preparer(6, conversation=True))
    else:
        print(preparer(int(sys.argv[1])) if len(sys.argv) > 1 else preparer())
