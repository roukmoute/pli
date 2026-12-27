"""Courrier de recette des « Nouveaux expéditeurs » en lignes compactes.

`boite` crée une boîte vide et affiche son adresse.
`expediteurs <adresse> <port>` y fait écrire trois expéditeurs jamais vus, que le tri
retient : une lettre HTML dont l’image distante est servie par le témoin de la sonde, sur
le port donné, puis deux lettres en texte.
"""

import sys

from captures import creer, ouvrir
from seed import require_ok
from regles import envoyer, lettre

HTML = """<html><body><p class="accroche" style="color:#2d6a4f">Les semis de printemps
arrivent.</p><img src="http://127.0.0.1:{port}/semis.png" width="120" height="40"
alt="Semis"></body></html>"""


def expediteurs(adresse, port):
    jardin = lettre(adresse, "Le Jardin partagé <jardin@recette.test>",
                    "Semis de printemps", "Les semis de printemps arrivent.")
    jardin.add_alternative(HTML.format(port=port), subtype="html")
    envoyer(jardin)
    envoyer(lettre(adresse, "Club de lecture <club@recette.test>",
                   "Prochaine séance", "Nous lirons un roman policier."))
    envoyer(lettre(adresse, "Promotions <promo@recette.test>",
                   "Offre exclusive", "Une offre à ne pas manquer."))


if __name__ == "__main__":
    if sys.argv[1:] == ["boite"]:
        print(creer("tri"))
    elif sys.argv[1:] == ["boite-avec-corbeille"]:
        adresse = creer("tri")
        with ouvrir(adresse) as boite:
            require_ok(boite.create("Corbeille"))
        print(adresse)
    elif len(sys.argv) == 4 and sys.argv[1] == "expediteurs":
        expediteurs(sys.argv[2], int(sys.argv[3]))
    else:
        sys.exit("Usage : tri-compact.py boite | expediteurs <adresse> <port>")
