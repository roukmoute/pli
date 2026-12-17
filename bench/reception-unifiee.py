"""Courrier fictif pour vérifier les deux identités par SMTP et les archives par IMAP."""
import json
import sys
from uuid import uuid4

from archivage import observer
from comptes import expediteurs
from rangement import creer
from screener import deliver


def preparer():
    alice, bob, temoin = [f"{nom}-{uuid4().hex}@recette.test" for nom in ("alice", "bob", "temoin")]
    for adresse, objet in [(alice, "Dossier bleu"), (bob, "Dossier vert")]:
        deliver(adresse, [objet], sender=temoin)
        creer(adresse, "Archives", "Brouillons", "Sent")
    deliver(temoin, ["Boîte de contrôle"], sender=temoin)
    return [alice, bob, temoin]


if __name__ == "__main__":
    action, *args = sys.argv[1:]
    if action == "preparer":
        resultat = preparer()
    elif action == "pages":
        resultat = [f"pages-{uuid4().hex}@recette.test" for _ in range(2)]
        for index, adresse in enumerate(resultat):
            deliver(adresse, [f"Lettre {n:03}" for n in range(index, 96, 2)])
    elif action == "listes":
        # Une infolettre et un reçu dans chaque boîte, à classer dans le Flux et les Justificatifs.
        infolettre, caisse = [f"{nom}-{uuid4().hex}@recette.test" for nom in ("infolettre", "caisse")]
        for adresse, lieu in zip(args, ("du nord", "du sud")):
            deliver(adresse, [f"Nouvelles {lieu}"], sender=infolettre)
            deliver(adresse, [f"Reçu {lieu}"], sender=caisse)
        resultat = True
    elif action == "arrivees":
        alice, bob, tiers = args
        deliver(alice, ["Invitation du nord"], sender=tiers)
        deliver(bob, ["Invitation du sud"], sender=tiers)
        resultat = True
    elif action == "expediteurs":
        resultat = expediteurs(args[0])
    elif action == "dossiers":
        resultat = observer(args[0])
    print(json.dumps(resultat))
