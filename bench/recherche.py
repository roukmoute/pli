"""Prépare les boîtes GreenMail d’un scénario de recherche. Chaque mot cherché tient
dans un seul champ d’une seule lettre de la boîte qui cherche : « chaudière » dans un
objet, « plomberie » dans un expéditeur, « tondeuse » dans un texte, « cerisier » dans
la première lettre d’un fil de deux. Six relevés remplissent plusieurs pages. Une autre
boîte, rattachée à un autre compte, emploie les mêmes mots. Imprime les adresses en JSON."""

import json
import smtplib
import sys
from email.message import EmailMessage
from uuid import uuid4

from screener import HOST, SMTPS, tls_client

ATELIER = "L’Atelier <atelier@recette.test>"


def lettre(adresse, expediteur, objet, texte, parent=None):
    message = EmailMessage()
    message["From"] = expediteur
    message["To"] = adresse
    message["Subject"] = objet
    message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
    if parent:
        message["In-Reply-To"] = parent
        message["References"] = parent
    message.set_content(texte)
    return message


def envoyer(lettres):
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        for message in lettres:
            smtp.send_message(message)


def preparer():
    boite = f"recherche-{uuid4().hex}@recette.test"
    autre = f"autre-{uuid4().hex}@recette.test"
    question = lettre(boite, ATELIER, "Élagage du cerisier", "Merci de passer mardi.")
    envoyer(
        [
            lettre(boite, ATELIER, "Chaudière en panne", "Le technicien viendra."),
            lettre(boite, "Plomberie Martin <contact@depannage.test>", "Rendez-vous", "À jeudi."),
            lettre(boite, ATELIER, "Nouvelles du jardin", "La tondeuse est réparée."),
            question,
            lettre(boite, ATELIER, "Re: une question", "Tout est prêt.", question["Message-ID"]),
            *(lettre(boite, ATELIER, f"Relevé n°{n}", "Relevé du mois.") for n in range(1, 7)),
            *(
                lettre(autre, ATELIER, f"{mot} de l’autre compte", "Tondeuse, Plomberie Martin.")
                for mot in ("Chaudière", "Relevé", "Cerisier")
            ),
        ]
    )
    return {"boite": boite, "autre": autre}


def demarcher(boite):
    """Lettre d’un expéditeur inconnu, arrivée après le rattachement de la boîte."""
    adresse = f"demarcheur-{uuid4().hex}@recette.test"
    envoyer([lettre(boite, f"Démarcheur <{adresse}>", "Chaudière à prix cassé", "Offre limitée.")])
    return adresse


if __name__ == "__main__":
    if sys.argv[1:] == ["--preparer"]:
        print(json.dumps(preparer()))
    elif sys.argv[1:2] == ["--demarcher"] and len(sys.argv) == 3:
        print(json.dumps(demarcher(sys.argv[2])))
    else:
        sys.exit("Usage : recherche.py --preparer | --demarcher <boîte>")
