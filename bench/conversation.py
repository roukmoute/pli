"""Boîte jetable d’une conversation, pour la lecture au clavier.

`boite` crée la boîte et affiche son adresse : « Plan du verger », trois lettres
d’Élise encore non lues, puis « Atelier du jeudi », plus récent et déjà lu.
`repondre <adresse> <rang>` ajoute au « Plan du verger » la réponse d’Élise de ce rang
(4 pour la première après les trois lettres).
`dossier <adresse> <nom>` crée ce dossier personnel dans la boîte.
"""

import imaplib
import smtplib
import sys
import time
from email.message import EmailMessage
from uuid import uuid4

from screener import HOST, IMAPS, SMTPS, tls_client

ELISE = "Élise <elise@recette.test>"
PLAN = ["plan-1", "plan-2", "plan-3"]


def envoyer(adresse, expediteur, sujet, texte, identifiant, parents=()):
    message = EmailMessage()
    message["From"] = expediteur
    message["To"] = adresse
    message["Subject"] = sujet
    message["Message-ID"] = f"<{identifiant}@recette.test>"
    if parents:
        message["In-Reply-To"] = f"<{parents[-1]}@recette.test>"
        message["References"] = " ".join(f"<{p}@recette.test>" for p in parents)
    message.set_content(texte)
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)
    # Une seconde d’écart : chaque lettre arrive après la précédente.
    time.sleep(1.1)


def boite():
    jeton = uuid4().hex
    adresse = f"conversation-{jeton}@recette.test"
    identifiants = [f"{nom}-{jeton}" for nom in PLAN]
    for rang, identifiant in enumerate(identifiants):
        sujet = "Plan du verger" if rang == 0 else "Re: Plan du verger"
        # Des lettres longues : le fil défile, et un saut à l’ouverture se verrait.
        texte = "\n".join(f"Lettre {rang + 1}, ligne {n} du plan." for n in range(1, 81))
        envoyer(adresse, ELISE, sujet, texte, identifiant, identifiants[:rang])
    envoyer(adresse, "Atelier <atelier@recette.test>", "Atelier du jeudi",
            "Rendez-vous jeudi.", f"atelier-{jeton}")
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as courrier:
        courrier.login(adresse, adresse)
        courrier.select("INBOX")
        _, trouves = courrier.uid("SEARCH", None, "SUBJECT", '"Atelier du jeudi"')
        for uid in trouves[0].split():
            courrier.uid("STORE", uid, "+FLAGS", "(\\Seen)")
    print(adresse)


def repondre(adresse, rang):
    jeton = adresse.split("@")[0].removeprefix("conversation-")
    identifiants = [f"plan-{n}-{jeton}" for n in range(1, rang)]
    envoyer(adresse, ELISE, "Re: Plan du verger", f"Précision {rang}.",
            f"plan-{rang}-{jeton}", identifiants)


def dossier(adresse, nom):
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as courrier:
        courrier.login(adresse, adresse)
        statut, _ = courrier.create(nom)
        if statut != "OK":
            sys.exit(f"Le dossier {nom} n’a pas pu être créé.")


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 4 and sys.argv[1] == "repondre":
        repondre(sys.argv[2], int(sys.argv[3]))
    elif len(sys.argv) == 4 and sys.argv[1] == "dossier":
        dossier(sys.argv[2], sys.argv[3])
    else:
        sys.exit("Usage : conversation.py boite | repondre <adresse> <rang> | dossier <adresse> <nom>")
