"""Boîtes jetables de la rédaction personnalisée et lecture des lettres qu’elles reçoivent.

`boite` crée une boîte, qu’une lettre d’accueil ouvre sur le banc, puis affiche son
adresse. `recus <adresse>` affiche en JSON les lettres reçues par cette boîte, hors
lettre d’accueil : objet, nom et adresse de l’expéditeur, texte et HTML. La boîte d’Alice,
partagée par toute la recette, n’est jamais modifiée.
"""

import imaplib
import json
import smtplib
import sys
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from uuid import uuid4

from screener import HOST, IMAPS, SMTPS, tls_client

ACCUEIL = "Bienvenue sur le banc"


def boite():
    adresse = f"redaction-{uuid4().hex}@recette.test"
    message = EmailMessage()
    message["From"] = "Accueil <accueil@recette.test>"
    message["To"] = adresse
    message["Subject"] = ACCUEIL
    message.set_content("Bienvenue.")
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)
    print(adresse)


def corps(lettre, genre):
    partie = lettre.get_body((genre,))
    if partie is None or partie.get_content_type() != f"text/{genre}":
        return None
    return partie.get_content()


def recus(adresse):
    connexion = imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8)
    lettres = []
    try:
        connexion.login(adresse, adresse)
        statut, _ = connexion.select("INBOX", readonly=True)
        assert statut == "OK"
        _, numeros = connexion.search(None, "ALL")
        for numero in numeros[0].split():
            _, donnees = connexion.fetch(numero, "(BODY.PEEK[])")
            source = next(d[1] for d in donnees if isinstance(d, tuple))
            lettre = BytesParser(policy=policy.default).parsebytes(source)
            if str(lettre["Subject"]) == ACCUEIL:
                continue
            expediteur = lettre["From"].addresses[0]
            lettres.append({
                "objet": str(lettre["Subject"]),
                "nom": expediteur.display_name,
                "adresse": expediteur.addr_spec,
                "texte": corps(lettre, "plain"),
                "html": corps(lettre, "html"),
                "parties_html": sum(
                    1 for p in lettre.walk() if p.get_content_type() == "text/html"
                ),
            })
    finally:
        connexion.logout()
    print(json.dumps(lettres, ensure_ascii=False))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 3 and sys.argv[1] == "recus":
        recus(sys.argv[2])
    else:
        sys.exit("Usage : redaction.py boite | recus <adresse>")
