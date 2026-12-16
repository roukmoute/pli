"""Boîte jetable d’un fil auquel la boîte a répondu après une lettre restée non lue.

Affiche l’adresse d’une boîte neuve, remplie avant toute connexion :
- « Commande de tasses » : une première lettre jamais lue le 1er décembre, une relance lue
  le 3, puis la réponse de la boîte, classée dans Sent le 5 ;
- « Vide-grenier », lu, du 4 décembre ;
- « Atelier poterie », non lu, du 2 décembre.
"""

import imaplib
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok

ATELIER = "Atelier Céramique <atelier@ceramique.test>"


def lettre(expediteur, destinataire, sujet, texte, identifiant, parents=()):
    message = EmailMessage()
    message["From"] = expediteur
    message["To"] = destinataire
    message["Subject"] = sujet
    message["Message-ID"] = f"<{identifiant}@recette.test>"
    if parents:
        message["In-Reply-To"] = f"<{parents[-1]}@recette.test>"
        message["References"] = " ".join(f"<{p}@recette.test>" for p in parents)
    message.set_content(texte)
    return message


def deposer(boite, dossier, message, jour, lue):
    moment = datetime(2026, 12, jour, 9, tzinfo=timezone.utc)
    message["Date"] = format_datetime(moment)
    drapeaux = r"(\Seen)" if lue else None
    arrivee = imaplib.Time2Internaldate(moment.timestamp())
    require_ok(boite.append(dossier, drapeaux, arrivee, message.as_bytes()))


def preparer():
    adresse = creer("repondu")
    jeton = uuid4().hex
    tasses = [f"tasses-{rang}-{jeton}" for rang in ("demande", "relance", "reponse")]
    with ouvrir(adresse) as boite:
        require_ok(boite.create("Sent"))
        require_ok(boite.subscribe("Sent"))
        deposer(boite, "INBOX", lettre(ATELIER, adresse, "Commande de tasses",
                                       "Vos tasses sont prêtes. Quelle taille préférez-vous ?",
                                       tasses[0]), 1, False)
        deposer(boite, "INBOX", lettre(ATELIER, adresse, "Re: Commande de tasses",
                                       "Petite relance : quelle taille préférez-vous ?",
                                       tasses[1], tasses[:1]), 3, True)
        deposer(boite, "Sent", lettre(adresse, ATELIER, "Re: Commande de tasses",
                                      "La grande taille, merci.", tasses[2], tasses[:2]), 5, True)
        deposer(boite, "INBOX", lettre("Noa <noa@recette.test>", adresse, "Vide-grenier",
                                       "Rendez-vous dimanche.", f"vide-{jeton}"), 4, True)
        deposer(boite, "INBOX", lettre("Atelier poterie <poterie@recette.test>", adresse,
                                       "Atelier poterie", "Inscriptions ouvertes.",
                                       f"poterie-{jeton}"), 2, False)
    return adresse


if __name__ == "__main__":
    print(preparer())
