"""Boîte jetable qui reçoit une lettre commerciale fictive, remplie avant toute connexion.

La lettre est un document HTML complet : titre, feuille de style, tableau de 600 px, un
logo de 150 × 50 px et une bannière de 2000 × 400 px, tous deux servis par le témoin de la
sonde, sur le port donné. Affiche l’adresse de la boîte.
"""

import imaplib
import sys
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import format_datetime
from uuid import uuid4

from captures import creer, ouvrir
from seed import require_ok

LETTRE = """<html><head><title>Soldes d’hiver</title>
<style>.titre {{ color: #c0392b; font-weight: 700 }}</style></head>
<body><center><table width="600" cellpadding="0" bgcolor="#ffffff">
<tr><td class="titre" style="font-size:20px">Les soldes commencent demain.</td></tr>
<tr><td><img src="http://127.0.0.1:{port}/logo.png" width="150" height="50" alt="Logo"></td></tr>
<tr><td><img src="http://127.0.0.1:{port}/banniere.png" width="2000" height="400"
alt="Bannière"></td></tr></table></center></body></html>"""


TRACEURS = """<p>Le catalogue est prêt. Retrouvez les nouveautés en boutique dès demain.</p>
<img src="https://images.recette.test/catalogue.png" alt="Catalogue" width="64" height="64">
<img src="https://spgo.io/q/fictif" alt="Suivi">
<img src="https://suivi.recette.test/unique" width="1" height="1" alt="Pixel">
<div style="background-image:url(https://suivi.recette.test/open.gif)"></div>"""


def preparer(port, traceurs=False):
    adresse = creer("forme")
    message = EmailMessage()
    message["From"] = "Boutique <boutique@recette.test>"
    message["To"] = adresse
    message["Subject"] = "Soldes d’hiver"
    message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
    moment = datetime(2026, 12, 10, 9, tzinfo=timezone.utc)
    message["Date"] = format_datetime(moment)
    message.set_content("Les soldes commencent demain.")
    message.add_alternative(TRACEURS if traceurs else LETTRE.format(port=port), subtype="html")
    arrivee = imaplib.Time2Internaldate(moment.timestamp())
    with ouvrir(adresse) as boite:
        require_ok(boite.append("INBOX", r"(\Seen)", arrivee, message.as_bytes()))
    return adresse


if __name__ == "__main__":
    print(preparer(int(sys.argv[1]), "traceurs" in sys.argv[2:]))
