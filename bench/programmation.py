"""Boîtes jetables des envois programmés et lettres reçues par leur correspondant.

`boite` crée la boîte `programme-<numéro>@recette.test`, qu’une lettre d’accueil ouvre
sur le banc, puis affiche son numéro. Son correspondant est
`destinataire-<numéro>@recette.test`. `recus <adresse>` affiche en JSON les lettres
reçues par cette adresse : objet et heure Unix d’arrivée, celle que la messagerie leur
donne à la remise. Une adresse qui n’a encore rien reçu n’a pas de boîte : la liste est
vide. La boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
"""

import imaplib
import json
import smtplib
import sys
import time
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from random import randrange

from screener import HOST, IMAPS, SMTPS, tls_client

ACCUEIL = "Bienvenue sur le banc"


def boite():
    numero = randrange(100_000_000, 999_999_999)
    message = EmailMessage()
    message["From"] = "Accueil <accueil@recette.test>"
    message["To"] = f"programme-{numero}@recette.test"
    message["Subject"] = ACCUEIL
    message.set_content("Bienvenue.")
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)
    print(numero)


def recus(adresse):
    connexion = imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8)
    lettres = []
    try:
        try:
            connexion.login(adresse, adresse)
        except imaplib.IMAP4.error:
            # GreenMail ne crée la boîte d’une adresse qu’à sa première lettre.
            print("[]")
            return
        statut, _ = connexion.select("INBOX", readonly=True)
        assert statut == "OK"
        _, numeros = connexion.search(None, "ALL")
        for numero in numeros[0].split():
            _, donnees = connexion.fetch(
                numero, "(INTERNALDATE BODY.PEEK[HEADER.FIELDS (SUBJECT)])"
            )
            entete = next(d for d in donnees if isinstance(d, tuple))
            arrivee = time.mktime(imaplib.Internaldate2tuple(entete[0]))
            objet = str(BytesParser(policy=policy.default).parsebytes(entete[1])["Subject"])
            if objet != ACCUEIL:
                lettres.append({"objet": objet, "arrivee": int(arrivee)})
    finally:
        connexion.logout()
    print(json.dumps(lettres, ensure_ascii=False))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 3 and sys.argv[1] == "recus":
        recus(sys.argv[2])
    else:
        sys.exit("Usage : programmation.py boite | recus <adresse>")
