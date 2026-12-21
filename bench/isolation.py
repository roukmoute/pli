"""Deux boîtes jetables aux UID identiques, pour la recette d’isolation entre comptes.

`boites` crée deux boîtes et y dépose, dans le même ordre, un acte accompagné d’une pièce
puis un rendez-vous : leurs Réceptions portent les mêmes UID. Chaque lettre porte un mot
propre à sa boîte, que seule une recherche de cette boîte doit trouver. La commande affiche
en JSON les deux adresses et leurs mots.
`livrer <adresse> <objet>` dépose une lettre de plus dans une boîte, d’un nouvel expéditeur
dont la commande affiche l’adresse.
`piege <adresse> <mot>` dépose une lettre piégée : chaque sorte de ressource distante qu’un
courrier HTML peut demander, toutes sur des domaines tiers. La lire ne doit en charger aucune.
La boîte d’Alice, partagée par toute la recette, n’est jamais modifiée.
"""

import json
import sys
from uuid import uuid4

from regles import envoyer, lettre

NOTAIRE = "Notaire <notaire@exemple.test>"


def deposer(adresse, mot):
    acte = lettre(adresse, NOTAIRE, f"Acte {mot}", f"Voici l’acte {mot}.")
    acte.add_attachment(
        f"Acte {mot}\n".encode() * 64,
        maintype="application",
        subtype="octet-stream",
        filename="acte.bin",
    )
    envoyer(acte)
    envoyer(lettre(adresse, NOTAIRE, f"Rendez-vous {mot}", "À jeudi."))


PIEGE = """<html><head>
<meta http-equiv="refresh" content="0;url=https://rafraichir.tiers.test/">
<link rel="stylesheet" href="https://style.tiers.test/feuille.css">
<link rel="preload" as="image" href="https://precharge.tiers.test/image.png">
<style>
@import url("https://style.tiers.test/import.css");
@font-face { font-family: Piege; src: url("https://police.tiers.test/piege.woff2"); }
body { font-family: Piege; background: url("https://fond.tiers.test/corps.png"); }
</style></head>
<body background="https://fond.tiers.test/attribut.png">
<p>Lettre piégée {mot}.</p>
<img src="https://pixel.tiers.test/ouvert.png" alt="pixel">
<img srcset="https://pixel.tiers.test/double.png 2x" alt="double">
<picture><source srcset="https://pixel.tiers.test/source.png"><img alt="image"></picture>
<div style="background-image:url('https://fond.tiers.test/bloc.png')">bloc</div>
<table background="https://fond.tiers.test/table.png"><tr><td>case</td></tr></table>
<svg width="10" height="10"><image href="https://svg.tiers.test/image.png" width="10" height="10"/></svg>
<video poster="https://video.tiers.test/affiche.png" src="https://video.tiers.test/film.mp4"></video>
<audio src="https://audio.tiers.test/son.mp3" autoplay></audio>
<iframe src="https://cadre.tiers.test/"></iframe>
<object data="https://objet.tiers.test/objet.swf"></object>
<embed src="https://objet.tiers.test/embed.swf">
<input type="image" src="https://pixel.tiers.test/bouton.png" alt="bouton">
<script src="https://script.tiers.test/espion.js"></script>
<a href="https://lien.tiers.test/article" target="_self"><strong>Voir sur le site</strong></a>
</body></html>"""


def piege(adresse, mot):
    message = lettre(adresse, "Lettre <piege@exemple.test>", f"Lettre piégée {mot}", f"Lettre piégée {mot}.")
    message.add_alternative(PIEGE.replace("{mot}", mot), subtype="html")
    envoyer(message)


def boites():
    jeton = uuid4().hex
    comptes = {}
    for nom in ("premier", "second"):
        adresse = f"isolation-{nom}-{jeton}@recette.test"
        mot = f"cadastre{nom}{jeton[:8]}"
        deposer(adresse, mot)
        comptes[nom] = {"adresse": adresse, "mot": mot}
    print(json.dumps(comptes))


if __name__ == "__main__":
    if sys.argv[1:] == ["boites"]:
        boites()
    elif len(sys.argv) == 4 and sys.argv[1] == "livrer":
        expediteur = f"greffe-{uuid4().hex}@exemple.test"
        envoyer(lettre(sys.argv[2], f"Greffe <{expediteur}>", sys.argv[3], "Une lettre de plus."))
        print(expediteur)
    elif len(sys.argv) == 4 and sys.argv[1] == "piege":
        piege(sys.argv[2], sys.argv[3])
    else:
        sys.exit("Usage : isolation.py boites | livrer <adresse> <objet> | piege <adresse> <mot>")
