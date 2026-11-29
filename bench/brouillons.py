"""Prépare une boîte GreenMail de recette avec son dossier Brouillons, ou relève les
lettres que ce dossier contient."""

import json
import sys
from email import policy
from email.parser import BytesParser
from uuid import uuid4

from rangement import creer, ouvrir
from screener import deliver
from seed import require_ok


def preparer():
    adresse = f"brouillons-{uuid4().hex}@recette.test"
    deliver(adresse, ["Fil A"])
    creer(adresse, "Brouillons")
    return adresse


def contacts(message, champ):
    return [
        {"nom": contact.display_name, "adresse": contact.addr_spec}
        for contact in (message[champ].addresses if message[champ] else ())
    ]


def corps(message, forme):
    partie = message.get_body((forme,))
    return partie.get_content() if partie else ""


def observer(adresse):
    with ouvrir(adresse) as boite:
        require_ok(boite.select("Brouillons", readonly=True))
        uids = require_ok(boite.uid("SEARCH", None, "ALL"))[0].split()
        lettres = []
        for uid in uids:
            reponse = require_ok(boite.uid("FETCH", uid, "(FLAGS BODY.PEEK[])"))
            attributs, source = next(p for p in reponse if isinstance(p, tuple))
            message = BytesParser(policy=policy.default).parsebytes(source)
            lettres.append(
                {
                    "objet": str(message["Subject"]),
                    "a": contacts(message, "To"),
                    "cc": contacts(message, "Cc"),
                    "cci": contacts(message, "Bcc"),
                    "brouillon": b"\\DRAFT" in attributs.upper(),
                    "en_reponse_a": str(message["In-Reply-To"] or ""),
                    "references": str(message["References"] or "").split(),
                    "texte": corps(message, "plain"),
                    "html": corps(message, "html"),
                }
            )
        return lettres


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        print(preparer())
    else:
        print(json.dumps(observer(sys.argv[1])))
