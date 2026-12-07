"""Prépare une boîte GreenMail qui a reçu une lettre et ses pièces : le reçu PDF et
le timbre du jeu base, une page HTML et un dessin SVG piégés, et le gros fichier de
mesures. Donne aussi l’empreinte de chaque pièce, et prépare une seconde boîte."""

import hashlib
import json
import smtplib
import sys
from email.message import EmailMessage
from pathlib import Path
from uuid import uuid4

from screener import HOST, SMTPS, deliver, tls_client

BENCH = Path(__file__).resolve().parent
PIECES = {
    "recu.pdf": ((BENCH / "fixtures/recu.pdf").read_bytes(), "application", "pdf"),
    "timbre.png": ((BENCH / "fixtures/timbre.png").read_bytes(), "image", "png"),
    "page.html": (b"<p>Page</p><script>document.title='piege'</script>", "text", "html"),
    "dessin.svg": (
        b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        "image",
        "svg+xml",
    ),
    "mesures.bin": (bytes(range(256)) * 8192, "application", "octet-stream"),
}


def preparer():
    adresse = f"pieces-{uuid4().hex}@recette.test"
    message = EmailMessage()
    message["From"] = "L’Atelier <atelier@recette.test>"
    message["To"] = adresse
    message["Subject"] = "Pièces de recette"
    message.set_content("Voici les pièces de la recette.")
    for nom, (octets, genre, sous_genre) in PIECES.items():
        message.add_attachment(octets, maintype=genre, subtype=sous_genre, filename=nom)
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)
    return adresse


def intrus():
    adresse = f"intrus-{uuid4().hex}@recette.test"
    deliver(adresse, ["Une autre boîte"])
    return adresse


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    elif sys.argv[1] == "--intrus":
        print(intrus())
    else:
        print(json.dumps({nom: hashlib.sha256(p[0]).hexdigest() for nom, p in PIECES.items()}))
