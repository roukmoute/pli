"""Boîtes jetables de « Mes fichiers » et lecture des lettres qu’elles reçoivent.

`boite` crée une boîte, qu’une lettre d’accueil ouvre sur le banc. La lettre porte une pièce
jointe, `devis.pdf` ; la commande affiche en JSON l’adresse de la boîte et l’empreinte
SHA-256 de la pièce. `recues <adresse>` affiche en JSON les lettres reçues par la boîte,
hors lettre d’accueil : leur objet, et pour chaque pièce son nom et son empreinte.
"""

import hashlib
import imaplib
import json
import smtplib
import sys
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from uuid import uuid4

from screener import HOST, IMAPS, SMTPS, tls_client

ACCUEIL = "Devis de l’atelier"
# Octets de la pièce d’accueil : un faux PDF, assez varié pour qu’une copie tronquée se voie.
PIECE = b"%PDF-1.4\n" + bytes(range(256)) * 8 + b"\n%%EOF\n"


def empreinte(octets):
    return hashlib.sha256(octets).hexdigest()


def boite():
    adresse = f"fichiers-{uuid4().hex}@recette.test"
    message = EmailMessage()
    message["From"] = "Atelier <atelier@recette.test>"
    message["To"] = adresse
    message["Subject"] = ACCUEIL
    message.set_content("Voici le devis.")
    message.add_attachment(PIECE, maintype="application", subtype="pdf", filename="devis.pdf")
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.send_message(message)
    print(json.dumps({"adresse": adresse, "empreinte": empreinte(PIECE)}))


def recues(adresse):
    lettres = []
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as imap:
        imap.login(adresse, adresse)
        imap.select("INBOX", readonly=True)
        _, numeros = imap.search(None, "ALL")
        for numero in numeros[0].split():
            _, donnees = imap.fetch(numero, "(RFC822)")
            lettre = BytesParser(policy=policy.default).parsebytes(donnees[0][1])
            if lettre["Subject"] == ACCUEIL:
                continue
            pieces = [
                {"nom": partie.get_filename(), "empreinte": empreinte(partie.get_content())}
                for partie in lettre.iter_attachments()
            ]
            lettres.append({"objet": str(lettre["Subject"]), "pieces": pieces})
    print(json.dumps(lettres))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 3 and sys.argv[1] == "recues":
        recues(sys.argv[2])
    else:
        sys.exit("Usage : mes-fichiers.py boite | recues <adresse>")
