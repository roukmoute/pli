"""Second appareil des parcours de classement : un client IMAP du banc, hors de Pli.

`boite` crée une boîte jetable, la remplit avant toute connexion du jeu de base du banc,
crée ses dossiers (Atelier, Archives, Corbeille, Indésirables) et affiche son adresse.
`etat <adresse>` affiche en JSON, pour chaque dossier de la boîte, sous-dossiers compris, les
objets des lettres qu’il contient réellement, triés.
`deplacer <adresse> <objet> <dossier>` déplace depuis INBOX la lettre de cet objet.
`livrer <adresse> <expediteur> <objet>` dépose une lettre de plus.
La boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
"""

import email
from email.header import decode_header, make_header
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
from captures import creer, ouvrir  # noqa: E402
from regles import envoyer, lettre  # noqa: E402
from seed import messages, require_ok  # noqa: E402

DOSSIERS = ("Atelier", "Archives", "Corbeille", "Indésirables")


def nom_imap(nom):
    """Nom de dossier en UTF-7 modifié, comme IMAP l’attend."""
    return '"' + nom.encode("utf-7").decode().replace("+", "&").replace("/", ",") + '"' if any(
        ord(c) > 127 for c in nom
    ) else f'"{nom}"'


def boite():
    adresse = creer("classement")
    with ouvrir(adresse) as client:
        for dossier in DOSSIERS:
            require_ok(client.create(nom_imap(dossier)))
            require_ok(client.subscribe(nom_imap(dossier)))
        for date, vue, brut in messages(20, 42):
            brut = brut.replace(b"alice@recette.test", adresse.encode())
            require_ok(client.append("INBOX", r"(\Seen)" if vue else None, date, brut))
    return adresse


def lettres(client, dossier, lecture=True):
    """UID et objet de chaque lettre du dossier, qui reste sélectionné."""
    total = int(require_ok(client.select(nom_imap(dossier), readonly=lecture))[0])
    if not total:
        return []
    entetes = require_ok(client.uid("fetch", "1:*", "(UID BODY.PEEK[HEADER.FIELDS (SUBJECT)])"))
    trouvees = []
    for partie in entetes:
        if isinstance(partie, tuple):
            uid = partie[0].split(b"UID ")[1].split()[0].decode()
            sujet = email.message_from_bytes(partie[1]).get("Subject", "")
            trouvees.append((uid, str(make_header(decode_header(sujet)))))
    return trouvees


def objets(client, dossier):
    return sorted(objet for _, objet in lettres(client, dossier))


def noms(client):
    """Les dossiers de la boîte, sous leur nom lisible."""
    trouves = []
    for ligne in require_ok(client.list()):
        nom = ligne.decode().rsplit(' "', 1)[-1].rstrip('"') if ligne.decode().endswith('"') else ligne.decode().rsplit(" ", 1)[-1]
        trouves.append(nom.replace("&", "+").replace(",", "/").encode().decode("utf-7") if "&" in nom else nom)
    return sorted(trouves)


def etat(adresse):
    with ouvrir(adresse) as client:
        return {dossier: objets(client, dossier) for dossier in noms(client)}


def deplacer(adresse, objet, dossier):
    with ouvrir(adresse) as client:
        uid = next(uid for uid, sujet in lettres(client, "INBOX", lecture=False) if sujet == objet)
        require_ok(client.uid("move", uid, nom_imap(dossier)))


if __name__ == "__main__":
    action = sys.argv[1:]
    if action == ["boite"]:
        print(boite())
    elif len(action) == 2 and action[0] == "etat":
        print(json.dumps(etat(action[1]), ensure_ascii=False))
    elif len(action) == 4 and action[0] == "deplacer":
        deplacer(*action[1:])
    elif len(action) == 4 and action[0] == "livrer":
        envoyer(lettre(action[1], action[2], action[3], "Une lettre de plus."))
    else:
        sys.exit("Usage : second_appareil.py boite | etat <adresse> | deplacer <adresse> <objet> <dossier>"
                 " | livrer <adresse> <expediteur> <objet>")
