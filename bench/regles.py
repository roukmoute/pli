"""Boîtes jetables des règles de tri.

`boite` crée une boîte avec les dossiers « Factures » et « Lettres », puis affiche son
adresse. `classer <adresse>` y dépose la facture d’un expéditeur jamais vu dans
« Factures », comme le ferait une règle de l’hébergeur, puis fait arriver en Réception la
lettre d’un autre expéditeur jamais vu. GreenMail n’applique aucune règle : le dépôt
direct dans le dossier tient lieu de celle d’Infomaniak. La boîte d’Alice, partagée par
toute la recette, n’est jamais modifiée.
"""

import imaplib
import smtplib
import sys
import time
from email.message import EmailMessage
from email.utils import formatdate
from uuid import uuid4

from screener import HOST, IMAPS, SMTPS, tls_client


def lettre(destinataire, expediteur, sujet, texte):
    message = EmailMessage()
    message["From"] = expediteur
    message["To"] = destinataire
    message["Subject"] = sujet
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = f"<regles-{uuid4().hex}@recette.test>"
    message.set_content(texte)
    return message


def envoyer(message):
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)


def courrier(adresse):
    connexion = imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8)
    connexion.login(adresse, adresse)
    return connexion


def boite():
    adresse = f"regles-{uuid4().hex}@recette.test"
    # La première lettre crée la boîte ; arrivée avant la connexion, elle n’attend pas au tri.
    envoyer(lettre(adresse, "Accueil <accueil@recette.test>", "Bienvenue", "Bienvenue."))
    with courrier(adresse) as connexion:
        for dossier in ("Factures", "Lettres"):
            statut, _ = connexion.create(dossier)
            assert statut == "OK", dossier
    print(adresse)


def classer(adresse):
    jeton = uuid4().hex
    facture = lettre(adresse, f"Facturation <facturation-{jeton}@fournisseur.test>",
                     "Facture de décembre", "Votre facture du mois.")
    with courrier(adresse) as connexion:
        statut, _ = connexion.append("Factures", None,
                                     imaplib.Time2Internaldate(time.time()),
                                     facture.as_bytes())
        assert statut == "OK"
    envoyer(lettre(adresse, f"Inconnu <inconnu-{jeton}@ailleurs.test>",
                   "Premier contact", "Bonjour."))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 3 and sys.argv[1] == "classer":
        classer(sys.argv[2])
    else:
        sys.exit("Usage : regles.py boite | classer <adresse>")
