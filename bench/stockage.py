"""Prépare la boîte GreenMail d’un scénario de stockage local : des lettres lourdes,
un fil de deux lettres et le dossier Brouillons. Imprime l’adresse de la boîte."""

import smtplib
import sys
from email.message import EmailMessage
from uuid import uuid4

from rangement import creer
from screener import HOST, SMTPS, tls_client

# Chaque lettre lourde pèse environ trente mille caractères une fois assainie.
LOURDE = "Ligne de recette pour le stockage local.\n" * 750


def envoyer(adresse, sujets, texte, fil=False):
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        parent = None
        for sujet in sujets:
            message = EmailMessage()
            message["From"] = "L’Atelier <atelier@recette.test>"
            message["To"] = adresse
            message["Subject"] = sujet
            message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
            if fil and parent:
                message["In-Reply-To"] = parent
                message["References"] = parent
            parent = message["Message-ID"]
            message.set_content(f"{sujet}.\n{texte}")
            smtp.send_message(message)


def preparer():
    adresse = f"stockage-{uuid4().hex}@recette.test"
    envoyer(adresse, [f"Lettre lourde {n}" for n in range(1, 6)], LOURDE)
    envoyer(adresse, ["Fil hors ligne", "Re: Fil hors ligne"], "Lettre courte.", fil=True)
    creer(adresse, "Brouillons")
    return adresse


if __name__ == "__main__" and sys.argv[1:] == ["--preparer"]:
    print(preparer())
