"""Deux boîtes du banc avec les mêmes dossiers et des UID identiques."""
import hashlib
import json
import sys
from uuid import uuid4
from email import policy
from email.parser import BytesParser

from rangement import creer, ouvrir
from screener import deliver
from seed import require_ok


def preparer():
    noms = []
    for prenom in ("Alice", "Bob"):
        adresse = f"{prenom.lower()}-{uuid4().hex}@recette.test"
        deliver(adresse, [f"Courrier de {prenom}"])
        creer(adresse, "Atelier", "Brouillons")
        noms.append(adresse)
    return noms


def courrier(adresse):
    with ouvrir(adresse) as boite:
        resultat = {}
        for dossier in ("INBOX", "Atelier"):
            require_ok(boite.select(dossier, readonly=True))
            uids = require_ok(boite.uid("SEARCH", None, "ALL"))[0].split()
            lettres = {}
            for uid in uids:
                reponse = require_ok(boite.uid("FETCH", uid, "(BODY.PEEK[])"))
                source = next(p[1] for p in reponse if isinstance(p, tuple))
                lettres[uid.decode()] = hashlib.sha256(source).hexdigest()
            resultat[dossier] = lettres
        return resultat


def expediteurs(adresse):
    with ouvrir(adresse) as boite:
        require_ok(boite.select("INBOX", readonly=True))
        uids = require_ok(boite.uid("SEARCH", None, "ALL"))[0].split()
        envoyeurs = []
        for uid in uids:
            reponse = require_ok(boite.uid("FETCH", uid, "(BODY.PEEK[HEADER.FIELDS (FROM)])"))
            entete = next(p[1] for p in reponse if isinstance(p, tuple))
            lettre = BytesParser(policy=policy.default).parsebytes(entete)
            envoyeurs.extend(a.addr_spec for a in lettre["From"].addresses)
        return envoyeurs


if __name__ == "__main__":
    if len(sys.argv) == 1:
        resultat = preparer()
    elif sys.argv[1] == "--expediteurs":
        resultat = expediteurs(sys.argv[2])
    else:
        resultat = courrier(sys.argv[1])
    print(json.dumps(resultat))
