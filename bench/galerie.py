"""Courrier de recette de la galerie « Pièces du courrier ».

`boite` crée une boîte jetable qui reçoit un PDF de la caisse, et affiche son adresse.
`attente <adresse>` lui dépose un PDF d’un expéditeur jamais vu : il attend au tri. La
boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
"""

import smtplib
import sys
from email.message import EmailMessage
from uuid import uuid4

from screener import HOST, SMTPS, tls_client

PDF = b"%PDF-1.4\n% Document fictif de recette\n%%EOF\n"


def envoyer(destinataire, expediteur, sujet, nom):
    message = EmailMessage()
    message["From"] = expediteur
    message["To"] = destinataire
    message["Subject"] = sujet
    message["Message-ID"] = f"<galerie-{uuid4().hex}@recette.test>"
    message.set_content("La pièce est jointe.")
    message.add_attachment(PDF, maintype="application", subtype="pdf", filename=nom)
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "attente":
        envoyer(sys.argv[2], f"inconnu-{uuid4().hex}@recette.test",
                "Devis en attente", "attente.pdf")
    elif sys.argv[1:] == ["boite"]:
        adresse = f"galerie-{uuid4().hex}@recette.test"
        envoyer(adresse, "caisse@recette.test", "Plan du voisin", "plan-voisin.pdf")
        print(adresse)
    else:
        sys.exit("Usage : galerie.py boite | attente <adresse>")
