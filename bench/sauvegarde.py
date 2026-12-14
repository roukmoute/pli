"""Boîte jetable de la recette de sauvegarde.

`boite` crée la boîte, que sa première lettre fait exister, et affiche son adresse.
`livrer <adresse>` y fait arriver deux lettres de deux nouveaux expéditeurs, l’un à
refuser, l’autre à garder, et affiche leurs adresses en JSON. La boîte d’Alice, partagée
par toute la recette, n’est jamais modifiée.
"""

import json
import sys
from uuid import uuid4

from regles import envoyer, lettre


def boite():
    adresse = f"sauvegarde-{uuid4().hex}@recette.test"
    envoyer(lettre(adresse, "Accueil <accueil@recette.test>", "Bienvenue", "Bienvenue."))
    print(adresse)


def livrer(adresse):
    jeton = uuid4().hex
    refuse = f"demarcheur-{jeton}@exemple.test"
    garde = f"verger-{jeton}@exemple.test"
    envoyer(lettre(adresse, f"Démarcheur <{refuse}>", "Offre exceptionnelle", "Achetez."))
    envoyer(lettre(adresse, f"Verger <{garde}>", "Récolte de pommes", "La récolte commence."))
    print(json.dumps({"refuse": refuse, "garde": garde}))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        boite()
    elif len(sys.argv) == 3 and sys.argv[1] == "livrer":
        livrer(sys.argv[2])
    else:
        sys.exit("Usage : sauvegarde.py boite | livrer <adresse>")
