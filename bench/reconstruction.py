"""Boîte de recette d’une reconstruction : un dossier que la messagerie recrée, une
lettre supprimée depuis un autre client, et les indicateurs lus directement sur GreenMail."""

import imaplib
import json
import sys
from datetime import datetime, timezone
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import format_datetime
from uuid import uuid4

from rangement import creer, ouvrir
from screener import deliver
from seed import require_ok

DATE = datetime(2026, 12, 1, 9, 30, tzinfo=timezone.utc)


def lettre(adresse, objet):
    """Lettre de projet identique à chaque dépôt : même Message-ID, même date, même taille."""
    jeton = adresse.split("@")[0].removeprefix("reconstruction-")
    message = EmailMessage()
    message["From"] = "L’Atelier <atelier@recette.test>"
    message["To"] = adresse
    message["Subject"] = objet
    message["Date"] = format_datetime(DATE)
    message["Message-ID"] = f"<{objet.split()[-1].lower()}-{jeton}@recette.test>"
    message.set_content(f"{objet}.")
    return message.as_bytes()


def deposer(boite, objets, adresse):
    for objet in objets:
        moment = imaplib.Time2Internaldate(DATE.timestamp())
        require_ok(boite.append("Projets", None, moment, lettre(adresse, objet)))


def preparer():
    adresse = f"reconstruction-{uuid4().hex}@recette.test"
    deliver(adresse, ["Lettre à supprimer", "Lettre à archiver", "Lettre gardée"])
    creer(adresse, "Projets", "Archives")
    with ouvrir(adresse) as boite:
        deposer(boite, ["Projet A", "Projet B"], adresse)
    return adresse


def uid_de(boite, dossier, objet):
    require_ok(boite.select(dossier))
    for uid in require_ok(boite.uid("SEARCH", None, "ALL"))[0].split():
        reponse = require_ok(boite.uid("FETCH", uid, "(FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT)])"))
        entete, source = next(p for p in reponse if isinstance(p, tuple))
        if str(BytesParser(policy=policy.default).parsebytes(source)["Subject"]) == objet:
            return uid, entete
    raise RuntimeError(f"Lettre introuvable : {objet}")


def supprimer(adresse, objet):
    """Un autre client supprime la lettre."""
    with ouvrir(adresse) as boite:
        uid, _ = uid_de(boite, "INBOX", objet)
        require_ok(boite.uid("STORE", uid, "+FLAGS", r"(\Deleted)"))
        require_ok(boite.expunge())


def regenerer(adresse):
    """La messagerie recrée Projets : une autre lettre reprend l’UID 1, « Projet A » disparaît."""
    with ouvrir(adresse) as boite:
        require_ok(boite.delete("Projets"))
        require_ok(boite.create("Projets"))
        require_ok(boite.subscribe("Projets"))
        deposer(boite, ["Projet Z", "Projet B"], adresse)


def drapeaux(adresse, dossier, objet):
    with ouvrir(adresse) as boite:
        _, entete = uid_de(boite, dossier, objet)
        return [f.decode() for f in imaplib.ParseFlags(entete)]


if __name__ == "__main__":
    action, *arguments = sys.argv[1:]
    if action == "--preparer":
        print(preparer())
    elif action == "--supprimer":
        supprimer(*arguments)
    elif action == "--regenerer":
        regenerer(*arguments)
    else:
        print(json.dumps(drapeaux(*arguments)))
