"""Prépare une boîte GreenMail de recette qui a reçu une lettre à laquelle répondre :
adresse de réponse, copies, contenu piégé et pièce jointe. Relève aussi ses brouillons."""

import json
import smtplib
import sys
from email.message import EmailMessage
from uuid import uuid4

from brouillons import observer
from rangement import creer
from screener import HOST, SMTPS, tls_client

ORIGINE = "<jardin-2@recette.test>"
PARENTS = "<jardin-0@recette.test> <jardin-1@recette.test>"
PIEGE = (
    "<p>Rendez-vous <b>samedi</b> au jardin.</p><script>alert(1)</script>"
    '<img src="https://images.recette.test/suivi.png" alt="">'
    '<a href="javascript:alert(2)">piège</a>'
)


def preparer():
    adresse = f"reponses-{uuid4().hex}@recette.test"
    message = EmailMessage()
    message["From"] = "Noa Martin <noa@recette.test>"
    message["Reply-To"] = "Atelier <reponses@recette.test>"
    message["To"] = f"{adresse}, Zoé Müller <zoe@exemple.test>"
    message["Cc"] = f"bob@exemple.test, zoe@exemple.test, {adresse.upper()}"
    message["Subject"] = "Le jardin"
    message["Date"] = "Sat, 28 Nov 2026 10:04:00 +0100"
    message["Message-ID"] = ORIGINE
    message["In-Reply-To"] = "<jardin-1@recette.test>"
    message["References"] = PARENTS
    message.set_content("Rendez-vous samedi au jardin.")
    message.add_alternative(PIEGE, subtype="html")
    message.add_attachment(
        b"%PDF-1.4 plan", maintype="application", subtype="pdf", filename="plan.pdf"
    )
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        # La copie cachée n’apparaît dans aucun en-tête de la lettre reçue.
        smtp.send_message(message, to_addrs=[adresse, "discret@exemple.test"])
    creer(adresse, "Brouillons")
    return adresse


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    else:
        print(json.dumps(observer(sys.argv[1])))
