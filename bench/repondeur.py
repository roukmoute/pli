"""Courrier de recette entre deux boîtes jetables sur le banc GreenMail."""
import json
import sys
from email import policy
from email.parser import BytesParser

from regles import courrier, envoyer, lettre


def lire(adresse):
    with courrier(adresse) as compte:
        compte.select("INBOX", readonly=True)
        for uid in compte.uid("search", None, "ALL")[1][0].split():
            brut = compte.uid("fetch", uid, "(BODY.PEEK[])")[1][0][1]
            message = BytesParser(policy=policy.default).parsebytes(brut)
            if message["Subject"] != "Bienvenue":
                yield {
                    "automatique": message["Auto-Submitted"],
                    "de": message["From"],
                    "vers": message["To"],
                    "parent": message["In-Reply-To"],
                    "texte": message.get_body().get_content().strip(),
                }


if __name__ == "__main__":
    commande, boite, *suite = sys.argv[1:]
    if commande == "lire":
        print(json.dumps(list(lire(boite))))
    elif commande == "ecrire":
        for sujet in ["Abonnement", "Bonjour", "Relance"]:
            message = lettre(boite, suite[0], sujet, "Texte privé.")
            if sujet == "Abonnement":
                message["List-Id"] = "<diffusion.recette.test>"
            if sujet == "Bonjour":
                print(message["Message-ID"])
            envoyer(message)
    else:
        sys.exit("Commande inconnue")
