"""Boîtes GreenMail des parcours chronométrés. Chaque commande imprime une ligne JSON.

boite <préfixe> <nombre>       crée une boîte et y dépose <nombre> lettres anciennes ;
expediteurs <adresse> <nombre> envoie une lettre de <nombre> expéditeurs inconnus ;
livrer <adresse> <objet> <expéditeur>
                               envoie une lettre et rend l’heure de fin de son envoi."""

import imaplib
import json
import smtplib
import socket
import sys
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
from screener import HOST, IMAPS, SMTPS, deliver, tls_client  # noqa: E402
from seed import require_ok  # noqa: E402

ATELIER = "L’Atelier <atelier@recette.test>"


def lettre(adresse, objet, texte, expediteur=ATELIER):
    message = EmailMessage()
    message["From"] = expediteur
    message["To"] = adresse
    message["Subject"] = objet
    message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
    message.set_content(texte)
    return message


def boite(prefixe, nombre):
    """Une boîte neuve : GreenMail la crée à sa première lettre, puis les autres
    arrivent par IMAP, datées une minute après la précédente. Son dossier Archives
    reçoit les fils archivés sans demander de choisir un dossier."""
    adresse = f"{prefixe}-{uuid4().hex}@recette.test"
    deliver(adresse, ["Bienvenue"])
    debut = datetime(2026, 1, 1, 8, tzinfo=timezone.utc)
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=30) as imap:
        # APPEND envoie le littéral et sa fin séparément, même sur la boucle locale.
        imap.socket().setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        imap.login(adresse, adresse)
        require_ok(imap.create("Archives"))
        require_ok(imap.subscribe("Archives"))
        for n in range(1, nombre + 1):
            message = lettre(adresse, f"Lettre n°{n}", f"Texte de la lettre n°{n}.")
            date = imaplib.Time2Internaldate(debut + timedelta(minutes=n))
            require_ok(imap.append("INBOX", None, date, message.as_bytes()))
    return {"adresse": adresse}


def envoyer(messages):
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        for message in messages:
            smtp.send_message(message)


def expediteurs(adresse, nombre):
    envoyer(
        lettre(adresse, f"Demande n°{n}", "Première lettre.",
               f"Expéditeur {n} <expediteur-{n}-{uuid4().hex}@recette.test>")
        for n in range(1, nombre + 1)
    )
    return {"expediteurs": nombre}


def livrer(adresse, objet, expediteur):
    envoyer([lettre(adresse, objet, "Arrivée chronométrée.", expediteur)])
    return {"envoye": time.time() * 1000}


if __name__ == "__main__":
    commandes = {"boite": boite, "expediteurs": expediteurs, "livrer": livrer}
    commande = commandes.get(sys.argv[1] if len(sys.argv) > 1 else "")
    if not commande:
        sys.exit(__doc__)
    arguments = [int(a) if a.isdigit() else a for a in sys.argv[2:]]
    print(json.dumps(commande(*arguments)), flush=True)
