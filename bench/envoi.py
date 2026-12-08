"""Correspondants jetables et lecture directe des exemplaires d’un envoi sur GreenMail."""

import json
import smtplib
import sys
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from uuid import uuid4

from rangement import creer, ouvrir
from screener import HOST, SMTPS, tls_client
from seed import require_ok


def preparer():
    jeton = uuid4().hex
    auteur = f"envoi-{jeton}@recette.test"
    message = EmailMessage()
    message["From"] = f"correspondant-{jeton}@recette.test"
    message["To"] = auteur
    message["Message-ID"] = f"<initial-{jeton}@recette.test>"
    message["Subject"] = "Plan de visite"
    message.set_content("Peux-tu joindre le plan ?")
    with smtplib.SMTP_SSL(HOST, SMTPS, context=tls_client(), timeout=8) as smtp:
        smtp.login("alice@recette.test", "alice-test")
        smtp.send_message(message)
    creer(auteur, "Brouillons", "Gesendet")
    return auteur


def exemplaires(adresse, dossier, sujet):
    with ouvrir(adresse) as boite:
        require_ok(boite.select(dossier, readonly=True))
        uids = require_ok(boite.uid("SEARCH", None, "ALL"))[0].split()
        messages = []
        for uid in uids:
            reponse = require_ok(boite.uid("FETCH", uid, "(UID FLAGS BODY.PEEK[])"))
            # Un brouillon peut disparaître entre SEARCH et FETCH pendant son classement.
            entree = next((p for p in reponse if isinstance(p, tuple)), None)
            if entree is None or b"\\DELETED" in entree[0].upper():
                continue
            source = entree[1]
            m = BytesParser(policy=policy.default).parsebytes(source)
            if sujet and str(m["Subject"]) != sujet:
                continue
            messages.append({
                "id": str(m["Message-ID"]), "parent": str(m["In-Reply-To"]),
                "references": str(m["References"]), "objet": str(m["Subject"]),
                "cci": [a.addr_spec for a in m["Bcc"].addresses] if m["Bcc"] else [],
                "texte": m.get_body(("plain",)).get_content().strip(),
                "pieces": [p.get_filename() for p in m.iter_attachments()
                           if p.get_payload(decode=True) == b"Voici le plan.\n"],
            })
        return messages


def classer(expediteur, destinataire, sujet):
    """Comme certains fournisseurs, classe dans Envoyés la lettre acceptée par le relais."""
    with ouvrir(destinataire) as boite:
        require_ok(boite.select("INBOX", readonly=True))
        for uid in require_ok(boite.uid("SEARCH", None, "ALL"))[0].split():
            reponse = require_ok(boite.uid("FETCH", uid, "(BODY.PEEK[])"))
            source = next(p for p in reponse if isinstance(p, tuple))[1]
            if str(BytesParser(policy=policy.default).parsebytes(source)["Subject"]) == sujet:
                break
        else:
            raise RuntimeError("Lettre introuvable chez son destinataire.")
    with ouvrir(expediteur) as boite:
        require_ok(boite.append("Gesendet", "(\\Seen)", None, source))


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    elif sys.argv[1] == "--classer":
        classer(*sys.argv[2:])
    else:
        print(json.dumps(exemplaires(*sys.argv[1:])))
