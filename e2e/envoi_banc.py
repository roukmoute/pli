"""Boîtes de l’envoi de bout en bout, sur le GreenMail du banc.

`preparer` crée l’auteur, lui fait écrire par un correspondant avec une personne en copie,
puis crée ses dossiers Brouillons et Gesendet ; affiche les adresses en JSON.
`exemplaires <adresse> <dossier> <objet>` lit chaque exemplaire de cet objet, en JSON.
`ecarter-envoyes <adresse>` renomme le dossier Envoyés (Gesendet) pour que la copie d’un
envoi y échoue ; `rendre-envoyes <adresse>` lui rend son nom. Un renommage garde l’identité
du dossier (UIDVALIDITY), que Pli connaît déjà.
"""

import json
from email.message import EmailMessage
from pathlib import Path
import smtplib
import sys
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
from envoi import exemplaires  # noqa: E402
from rangement import creer, ouvrir  # noqa: E402
from screener import HOST, SMTPS, tls_client  # noqa: E402
from seed import require_ok  # noqa: E402


def preparer():
    jeton = uuid4().hex
    auteur, correspondant, copie = (
        f"{role}-{jeton}@recette.test" for role in ("envoi", "correspondant", "copie")
    )
    message = EmailMessage()
    message["From"] = correspondant
    message["To"] = auteur
    message["Cc"] = copie
    message["Message-ID"] = f"<initial-{jeton}@recette.test>"
    message["Subject"] = "Plan de visite"
    message.set_content("Peux-tu joindre le plan ?")
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)
    creer(auteur, "Brouillons", "Gesendet")
    return {
        "auteur": auteur,
        "correspondant": correspondant,
        "copie": copie,
        "message_id": message["Message-ID"],
        "jeton": jeton,
    }


ECARTE = "Gesendet-ecarte"


def ecarter_envoyes(adresse):
    with ouvrir(adresse) as boite:
        require_ok(boite.rename("Gesendet", ECARTE))


def rendre_envoyes(adresse):
    with ouvrir(adresse) as boite:
        require_ok(boite.rename(ECARTE, "Gesendet"))


if __name__ == "__main__":
    action = sys.argv[1:]
    if action == ["preparer"]:
        print(json.dumps(preparer()))
    elif len(action) == 4 and action[0] == "exemplaires":
        print(json.dumps(exemplaires(*action[1:]), ensure_ascii=False))
    elif len(action) == 2 and action[0] == "ecarter-envoyes":
        ecarter_envoyes(action[1])
    elif len(action) == 2 and action[0] == "rendre-envoyes":
        rendre_envoyes(action[1])
    else:
        sys.exit("Usage : envoi_banc.py preparer | exemplaires <adresse> <dossier> <objet>"
                 " | ecarter-envoyes <adresse> | rendre-envoyes <adresse>")
