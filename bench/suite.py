"""Boîtes jetables de « Répondre à la suite » et lecture de ce que reçoit chaque correspondant.

`preparer <rôle>…` crée une boîte qui reçoit une lettre de chaque correspondant, un par
rôle, puis affiche en JSON son adresse et, pour chaque objet, l’adresse du correspondant
et le Message-ID de sa lettre. Le relais de recette décide d’après le début de l’adresse
d’un destinataire : un rôle « refuse » ou « coupure » piège la réponse.
`recus <adresse>` affiche en JSON les lettres reçues par ce correspondant : objet, lettre
à laquelle elle répond et texte. Un correspondant qui n’a rien reçu n’a pas encore de
boîte. La boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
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

OBJETS = ["Le plan", "Le devis", "La sortie"]


def preparer(roles):
    numero = uuid4().hex[:12]
    adresse = f"suite-{numero}@recette.test"
    lettres = {}
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        for role, objet in zip(roles, OBJETS, strict=False):
            correspondant = f"{role}-{numero}@recette.test"
            message = EmailMessage()
            message["From"] = f"{role.capitalize()} <{correspondant}>"
            message["To"] = adresse
            message["Subject"] = objet
            message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
            message.set_content(f"{objet} : qu’en pensez-vous ?")
            smtp.send_message(message)
            lettres[objet] = {
                "correspondant": correspondant,
                "message_id": message["Message-ID"].strip("<>"),
            }
    print(json.dumps({"adresse": adresse, "lettres": lettres}, ensure_ascii=False))


def recus(adresse):
    connexion = imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8)
    lettres = []
    try:
        try:
            connexion.login(adresse, adresse)
        except imaplib.IMAP4.error:
            # GreenMail ne crée la boîte d’un correspondant qu’à sa première lettre.
            print("[]")
            return
        statut, _ = connexion.select("INBOX", readonly=True)
        assert statut == "OK"
        _, numeros = connexion.search(None, "ALL")
        for numero in numeros[0].split():
            _, donnees = connexion.fetch(numero, "(BODY.PEEK[])")
            source = next(d[1] for d in donnees if isinstance(d, tuple))
            lettre = BytesParser(policy=policy.default).parsebytes(source)
            texte = lettre.get_body(("plain",))
            lettres.append({
                "objet": str(lettre["Subject"]),
                "en_reponse_a": str(lettre["In-Reply-To"] or "").strip("<>"),
                "expediteur": lettre["From"].addresses[0].addr_spec,
                "destinataires": [a.addr_spec for a in lettre["To"].addresses],
                "pieces": [p.get_filename() for p in lettre.iter_attachments()],
                "texte": texte.get_content() if texte else "",
            })
    finally:
        connexion.logout()
    print(json.dumps(lettres, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "preparer":
        preparer(sys.argv[2:])
    elif len(sys.argv) == 3 and sys.argv[1] == "recus":
        recus(sys.argv[2])
    else:
        sys.exit("Usage : suite.py preparer <rôle>… | recus <adresse>")
