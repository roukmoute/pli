"""Prépare les boîtes GreenMail des scénarios de recherche avancée et imprime leurs
adresses en JSON. Chaque lettre est déposée par IMAP avec sa date de réception.

--arbre : un dossier Projets, son sous-dossier Projets.2026, un voisin « Projets
anciens » et un dossier Divers. Sept rapports y croisent destinataire, pièce et date ;
une autre boîte, rattachée à un autre compte, a aussi son rapport dans Projets.
--en-ligne : trois comptes rendus en Réception, dont deux parlent de tondeuse loin dans
leur texte, hors de l’extrait que l’index connaît ; l’autre boîte en a un aussi.
--ecran : un rapport avec une pièce, rangé dans Divers ; Projets reste vide."""

import imaplib
import json
import sys
from datetime import datetime, timezone
from email.message import EmailMessage
from uuid import uuid4

from screener import HOST, IMAPS, deliver, tls_client
from seed import require_ok

ATELIER = "L’Atelier <atelier@recette.test>"
LEA = "Léa Rivière <lea@recette.test>"
BOB = "Bob Martin <bob@recette.test>"
# Un long début de lettre repousse le mot cherché hors de l’extrait.
PREAMBULE = "La réunion du comité de quartier s’est tenue comme prévu. " * 12


def lettre(destinataire, objet, texte, piece=None):
    message = EmailMessage()
    message["From"] = ATELIER
    message["To"] = destinataire
    message["Subject"] = objet
    message["Message-ID"] = f"<{uuid4().hex}@recette.test>"
    message.set_content(texte)
    if piece:
        message.add_attachment(
            b"%PDF-1.4 recette", maintype="application", subtype="pdf", filename=piece
        )
    return message


def deposer(adresse, dossiers, lettres):
    """Crée les dossiers, puis dépose chaque lettre à midi (UTC) de son jour. imaplib
    ne cite pas les noms de dossier : « Projets anciens » le serait mal sans guillemets."""
    with imaplib.IMAP4_SSL(HOST, IMAPS, ssl_context=tls_client(), timeout=8) as boite:
        boite.login(adresse, adresse)
        for dossier in dossiers:
            require_ok(boite.create(f'"{dossier}"'))
            require_ok(boite.subscribe(f'"{dossier}"'))
        for dossier, jour, message in lettres:
            date = datetime(*jour, 12, tzinfo=timezone.utc)
            require_ok(
                boite.append(
                    f'"{dossier}"', None, imaplib.Time2Internaldate(date), message.as_bytes()
                )
            )


def boites(prefixe):
    """Une boîte de scénario et celle d’un autre compte, connues de GreenMail."""
    boite = f"{prefixe}-{uuid4().hex}@recette.test"
    autre = f"autre-{uuid4().hex}@recette.test"
    deliver(boite, ["Bienvenue"])
    deliver(autre, ["Bienvenue"])
    return boite, autre


def arbre():
    boite, autre = boites("avancee")
    deposer(
        boite,
        ["Projets", "Projets.2026", "Projets anciens", "Divers"],
        [
            ("Projets", (2026, 3, 10), lettre(LEA, "Rapport de mars", "Le chantier avance.", "devis.pdf")),
            ("Projets", (2026, 3, 11), lettre(BOB, "Rapport pour Bob", "Le chantier avance.", "devis.pdf")),
            ("Projets.2026", (2026, 3, 15), lettre(LEA, "Rapport du jardin", "Tout pousse.", "plan.pdf")),
            ("Projets.2026", (2026, 3, 16), lettre(LEA, "Rapport sans pièce", "Rien de joint.")),
            ("Projets.2026", (2026, 1, 5), lettre(LEA, "Rapport de janvier", "Il gèle.", "gel.pdf")),
            ("Projets anciens", (2026, 3, 12), lettre(LEA, "Rapport ancien", "Classé.", "ancien.pdf")),
            ("Divers", (2026, 3, 13), lettre(LEA, "Rapport divers", "À part.", "divers.pdf")),
        ],
    )
    deposer(
        autre,
        ["Projets"],
        [("Projets", (2026, 3, 14), lettre(LEA, "Rapport de l’autre compte", "Ailleurs.", "devis.pdf"))],
    )
    return {"boite": boite, "autre": autre}


def en_ligne():
    boite, autre = boites("en-ligne")
    deposer(
        boite,
        [],
        [
            ("INBOX", (2026, 3, 1), lettre(LEA, "Compte rendu du lundi", PREAMBULE + "La tondeuse est réparée.")),
            ("INBOX", (2026, 3, 2), lettre(LEA, "Compte rendu du mardi", PREAMBULE + "La tondeuse est rangée.")),
            ("INBOX", (2026, 3, 3), lettre(LEA, "Compte rendu du mercredi", "Rien à signaler.")),
        ],
    )
    deposer(
        autre,
        [],
        [("INBOX", (2026, 3, 4), lettre(LEA, "Compte rendu de l’autre compte", PREAMBULE + "Sa tondeuse aussi."))],
    )
    return {"boite": boite, "autre": autre}


def ecran():
    boite, _ = boites("ecran")
    deposer(
        boite,
        ["Projets", "Divers"],
        [("Divers", (2026, 3, 13), lettre(LEA, "Rapport divers", "À part.", "divers.pdf"))],
    )
    return {"boite": boite}


if __name__ == "__main__":
    modes = {"--arbre": arbre, "--en-ligne": en_ligne, "--ecran": ecran}
    if len(sys.argv) != 2 or sys.argv[1] not in modes:
        sys.exit("Usage : recherche_avancee.py --arbre | --en-ligne | --ecran")
    print(json.dumps(modes[sys.argv[1]]()))
