"""Compare le message exporté et la pièce du brouillon avec la lettre reçue en IMAP."""
import hashlib
import json
import sys
from email import policy
from email.parser import BytesParser
from uuid import uuid4

from archivage import lettres
from rangement import creer, ouvrir
from screener import deliver
from seed import require_ok


def examiner(adresse, dossier):
    with ouvrir(adresse) as boite:
        require_ok(boite.select(dossier, readonly=True))
        for uid in require_ok(boite.uid("SEARCH", None, "ALL"))[0].split():
            rep = require_ok(boite.uid("FETCH", uid, "(FLAGS BODY.PEEK[])"))
            attrs, source = next(x for x in rep if isinstance(x, tuple))
            if dossier == "INBOX":
                if b"Subject: Premier billet" in source:
                    return {"empreinte": hashlib.sha256(source).hexdigest(), "lu": b"\\SEEN" in attrs.upper()}
            else:
                lettre = BytesParser(policy=policy.default).parsebytes(source)
                for piece in lettre.iter_attachments():
                    if piece.get_filename() == "message.eml":
                        return {"objet": str(piece.get_content()["Subject"]), "type": piece.get_content_type()}
    return {}


if __name__ == "__main__":
    if sys.argv[1] == "--preparer":
        adresse = f"originaux-{uuid4().hex}@recette.test"
        deliver(adresse, ["Premier billet", "Dernier billet"], thread=True)
        creer(adresse, "Brouillons", "Spam")
        print(adresse)
    elif sys.argv[1] == "--dossiers":
        with ouvrir(sys.argv[2]) as boite:
            print(json.dumps({nom: [objet for objet, _ in lettres(boite, nom)]
                              for nom in ("INBOX", "Spam")}))
    else:
        print(json.dumps(examiner(*sys.argv[1:])))
