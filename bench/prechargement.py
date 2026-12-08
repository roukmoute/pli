"""Boîte de recette du préchargement : dix mille lettres anciennes à indexer, puis
quelques lettres récentes à lire, à précharger ou à ouvrir, dont une lourde.

L’historique s’indexe des UID les plus récents aux plus anciens : les lettres récentes
arrivent après les archives pour être indexées dès le premier lot."""

import imaplib
import json
import socket
import sys
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from rangement import ouvrir
from screener import deliver
from seed import require_ok

DEBUT = datetime(2024, 1, 1, 8, tzinfo=timezone.utc)
# Pièce jointe au-delà de la taille préchargée par le webmail (256 Kio).
PIECE = bytes(range(256)) * 1600


def archive(adresse, rang):
    message = EmailMessage()
    message["From"] = "Les archives <archives@recette.test>"
    message["To"] = adresse
    message["Subject"] = f"Archive {rang}"
    date = DEBUT + timedelta(minutes=rang)
    message["Date"] = format_datetime(date)
    message["Message-ID"] = f"<archive-{rang}-{uuid4().hex}@recette.test>"
    message.set_content(f"Archive numéro {rang}.")
    return date, message.as_bytes()


def lourde(adresse):
    message = EmailMessage()
    message["From"] = "L’Atelier <atelier@recette.test>"
    message["To"] = adresse
    message["Subject"] = "Lettre lourde"
    message["Date"] = format_datetime(datetime.now(timezone.utc))
    message["Message-ID"] = f"<lourde-{uuid4().hex}@recette.test>"
    message.set_content("Le dossier complet est joint.")
    message.add_attachment(PIECE, maintype="application", subtype="octet-stream",
                           filename="dossier.bin")
    return message.as_bytes()


def preparer(nombre):
    adresse = f"prechargement-{uuid4().hex}@recette.test"
    # La première livraison crée la boîte sur la messagerie de recette.
    deliver(adresse, ["Archive 0"])
    with ouvrir(adresse) as boite:
        # APPEND envoie le littéral et sa fin séparément, même sur la boucle locale.
        boite.socket().setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        for rang in range(1, nombre):
            date, octets = archive(adresse, rang)
            moment = imaplib.Time2Internaldate(date.timestamp())
            require_ok(boite.append("INBOX", r"(\Seen)", moment, octets))
    deliver(adresse, ["Fil A", "Re: Fil A"], thread=True)
    deliver(adresse, ["Lettre simple", "Lettre partagée"])
    with ouvrir(adresse) as boite:
        require_ok(boite.append("INBOX", None, None, lourde(adresse)))
    return adresse


def lue(adresse, objet):
    """Indicateurs de la lettre lus directement sur la messagerie."""
    with ouvrir(adresse) as boite:
        require_ok(boite.select("INBOX", readonly=True))
        uids = require_ok(boite.uid("SEARCH", None, "SUBJECT", f'"{objet}"'))[0].split()
        drapeaux = require_ok(boite.uid("FETCH", uids[-1], "(FLAGS)"))[0]
        return b"\\Seen" in drapeaux


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer(int(sys.argv[2])))
    elif sys.argv[1] == "--lue":
        print(json.dumps(lue(sys.argv[2], sys.argv[3])))
    else:
        raise SystemExit(f"Commande inconnue : {sys.argv[1]}")
