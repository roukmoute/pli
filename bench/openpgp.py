"""Boîtes jetables des lettres OpenPGP, et lettres reçues en source brute.

`boite` crée la boîte `pgp-<numéro>@recette.test`, qu’une lettre d’accueil ouvre sur le
banc, puis affiche son numéro. Son correspondant est `correspondant-<numéro>@recette.test`.
`sources <adresse>` affiche en JSON la source brute, en base64, de chaque lettre reçue par
cette adresse, hors accueil ; une adresse qui n’a encore rien reçu n’a pas de boîte.
`deposer <adresse> <fichier>` remet à cette adresse la lettre brute du fichier.
`analyser <fichier>` affiche en JSON le texte et les pièces, en base64, d’une entité MIME.
La boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
"""

import base64
import imaplib
import json
import smtplib
import sys
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from random import randrange

from screener import HOST, IMAPS, SMTPS, tls_client

ACCUEIL = "Bienvenue sur le banc"


def envoyer(destinataire, lettre):
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.sendmail("accueil@recette.test", [destinataire], lettre)


def boite():
    numero = randrange(100_000_000, 999_999_999)
    message = EmailMessage()
    message["From"] = "Accueil <accueil@recette.test>"
    message["To"] = f"pgp-{numero}@recette.test"
    message["Subject"] = ACCUEIL
    message.set_content("Bienvenue.")
    envoyer(message["To"], message.as_bytes())
    print(numero)


def sources(adresse):
    connexion = imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8)
    brutes = []
    try:
        try:
            connexion.login(adresse, adresse)
        except imaplib.IMAP4.error:
            print("[]")
            return
        statut, _ = connexion.select("INBOX", readonly=True)
        assert statut == "OK"
        _, numeros = connexion.search(None, "ALL")
        for numero in numeros[0].split():
            _, donnees = connexion.fetch(numero, "(BODY.PEEK[])")
            source = next(d[1] for d in donnees if isinstance(d, tuple))
            entete = BytesParser(policy=policy.default).parsebytes(source, headersonly=True)
            if str(entete["Subject"]) != ACCUEIL:
                brutes.append(base64.b64encode(source).decode())
    finally:
        connexion.logout()
    print(json.dumps(brutes))


def deposer(adresse, fichier):
    with open(fichier, "rb") as lettre:
        envoyer(adresse, lettre.read())


def analyser(fichier):
    with open(fichier, "rb") as entite:
        lettre = BytesParser(policy=policy.default).parsebytes(entite.read())
    texte = lettre.get_body(("plain",))
    pieces = [
        {
            "nom": piece.get_filename(),
            "contenu": base64.b64encode(piece.get_payload(decode=True)).decode(),
        }
        for piece in lettre.iter_attachments()
    ]
    print(json.dumps({"texte": texte.get_content() if texte else "", "pieces": pieces}))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 3 and sys.argv[1] == "sources":
        sources(sys.argv[2])
    elif len(sys.argv) == 4 and sys.argv[1] == "deposer":
        deposer(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 3 and sys.argv[1] == "analyser":
        analyser(sys.argv[2])
    else:
        sys.exit("Usage : openpgp.py boite | sources <adresse> | deposer <adresse> <fichier> | analyser <fichier>")
