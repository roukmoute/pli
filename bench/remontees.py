"""Boîte jetable dotée d’un dossier Sent, pour la remontée sans réponse. `--preparer`
affiche son adresse ; `--repondre <adresse> <message-id>` y dépose, dans INBOX, la réponse
d’un correspondant à la lettre de ce Message-ID."""

import sys
import time
from email.message import EmailMessage
from email.utils import format_datetime
from datetime import datetime, timezone
from imaplib import Time2Internaldate
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok


def preparer():
    adresse = creer("remontees")
    with ouvrir(adresse) as boite:
        require_ok(boite.create("Sent"))
        require_ok(boite.subscribe("Sent"))
    return adresse


def repondre(adresse, message_id):
    message = EmailMessage()
    message["From"] = "Zoé Müller <zoe@exemple.test>"
    message["To"] = adresse
    message["Subject"] = "Re: Question rapide"
    message["Message-ID"] = f"<{uuid4().hex}@exemple.test>"
    message["In-Reply-To"] = f"<{message_id}>"
    message["References"] = f"<{message_id}>"
    message["Date"] = format_datetime(datetime.now(timezone.utc))
    message.set_content("Oui, c’est bon pour moi.")
    with ouvrir(adresse) as boite:
        require_ok(boite.append("INBOX", "", Time2Internaldate(time.time()), message.as_bytes()))


if __name__ == "__main__":
    if sys.argv[1:] == ["--preparer"]:
        print(preparer())
    else:
        repondre(sys.argv[2], sys.argv[3])
