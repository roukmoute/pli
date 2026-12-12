"""Budget de la recherche : la première page arrive en moins de 300 ms sur 100 000
lettres fictives, index chaud.

La mesure vise le serveur compilé en mode release, lancé sur une base neuve :

    cargo build --release --manifest-path server/Cargo.toml --locked
    python3 bench/recherche_performance.py

Le script garnit 110 000 lettres sur deux comptes, dont 8 000 avec leur texte et une
sur dix avec une pièce nommée, puis demande six fois la première page de recherches
représentatives, critères avancés compris. Le premier passage chauffe l’index ; le pire
des cinq suivants doit tenir le budget. Il n’est lancé par aucun contrôle : sa durée
dépend de la machine.
"""

import hashlib
import json
import os
import random
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

DEPOT = Path(__file__).resolve().parent.parent
SERVEUR = DEPOT / "server/target/release/webmail-server"
BUDGET = 0.300
MOTS = """facture réunion projet contrat livraison commande paiement relance rendez-vous
dossier rapport budget planning équipe client fournisseur devis offre stage congés vacances
anniversaire photo voyage train hôtel billet réservation banque impôts assurance mutuelle
médecin école cantine mairie association concert musée théâtre cinéma livre lecture jardin
cuisine recette marché vélo course""".split()
COURANTS = "le la les de des du un une et à en pour avec sur dans par".split()
NOMS = "Dupont Martin Bernard Thomas Petit Robert Richard Durand Leroy Moreau".split()
# Jours de réception des Archives d’Alice et de leur sous-dossier : 30 jours.
DEPUIS = 1_612_500_000
AVANT = DEPUIS + 30 * 86_400
RECHERCHES = [
    {"requete": "facture", "perimetre": "reception"},
    {"requete": "réunion projet", "perimetre": "reception"},
    {"requete": "devis cantine théâtre", "perimetre": "reception"},
    {"requete": "dupont", "perimetre": "reception"},
    {"requete": "fact", "perimetre": "reception"},
    {"requete": "facture", "perimetre": "dossier/1"},
    {"requete": "facture", "perimetre": "dossier/2"},
    {"requete": "facture", "perimetre": "flux"},
    {"requete": "le", "perimetre": "reception"},
    {"requete": "facture", "perimetre": "tout"},
    {"requete": "le", "perimetre": "tout"},
    {"requete": "", "destinataire": "martin", "pieces": "1", "perimetre": "tout"},
    {
        "requete": "",
        "destinataire": "martin",
        "depuis": DEPUIS,
        "avant": AVANT,
        "perimetre": "dossier/2",
        "sous_dossiers": "1",
    },
    {"requete": "rapport", "piece": "devis", "perimetre": "tout"},
    {"requete": "", "expediteur": "dupont", "objet": "facture", "perimetre": "reception"},
]


def phrase(tirage, mots):
    return " ".join(
        tirage.choice(COURANTS if tirage.random() < 0.5 else MOTS) for _ in range(mots)
    )


def garnir(chemin, jeton):
    """Alice : 80 000 lettres en Réception, dont les 10 000 dernières passent par le
    tri, 10 000 aux Archives et 10 000 dans leur sous-dossier ; 8 000 ont leur texte.
    Bob : 10 000 lettres. Les destinataires varient ; une lettre sur dix a une pièce."""
    tirage = random.Random(42)
    db = sqlite3.connect(chemin, timeout=30, isolation_level=None)
    db.executescript("""
        DROP TRIGGER list_message_insert;
        DROP TRIGGER import_message_counted;
        INSERT INTO server_profiles(id,name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,domains,active,local_test) VALUES(1,'Banc','127.0.0.1',9,'implicit','127.0.0.1',9,'implicit','[]',1,1);
        INSERT INTO users VALUES(1),(2);
        INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x''),(2,2,'bob@recette.test',1,x'');
        INSERT INTO folders(id,account_id,remote_path,delimiter,role,uidvalidity,uidnext) VALUES
            (1,1,'INBOX','/','inbox',1,200000),(2,1,'Archives','/','archive',1,200000),
            (3,2,'INBOX','/','inbox',1,200000),(4,1,'Archives/2025','/',NULL,1,200000);
        INSERT INTO inbox_markers VALUES(1,1,70001),(2,1,200000);
    """)
    db.execute("BEGIN")
    db.execute(
        "INSERT INTO sessions VALUES(?,1,unixepoch()+3600)",
        (hashlib.sha256(jeton).digest(),),
    )
    expediteurs = [f"{NOMS[n % len(NOMS)].lower()}.{n}@exemple.test" for n in range(2000)]
    for adresse in expediteurs:
        etat, destination = tirage.choice(
            [("en_attente", "reception")] * 2 + [("refuse", "reception")]
            + [("accepte", "flux")] * 2 + [("accepte", "reception")] * 5
        )
        db.execute(
            "INSERT INTO sender_decisions(account_id,address,state,destination) VALUES(1,?,?,?)",
            (adresse, etat, destination),
        )
    destinataires = [
        json.dumps({"to": [{"address": f"{nom.lower()}@recette.test", "name": nom}], "cc": [], "bcc": []})
        for nom in NOMS
    ]
    fil = reste = 0
    date = 1_600_000_000
    lettres = []
    for compte, dossier, nombre in ((1, 1, 80_000), (1, 2, 10_000), (1, 4, 10_000), (2, 3, 10_000)):
        for uid in range(1, nombre + 1):
            if reste == 0:
                fil += 1
                reste = tirage.randint(1, 5)
            reste -= 1
            date += tirage.randint(10, 300)
            piece = f"{tirage.choice(MOTS)}-{uid}.pdf" if uid % 10 == 0 else ""
            lettres.append((
                compte, dossier, uid, f"<{fil}-{uid}@x>", tirage.choice(expediteurs),
                tirage.choice(NOMS), tirage.choice(destinataires),
                phrase(tirage, tirage.randint(3, 8)), date, date, bool(piece),
                phrase(tirage, 15), f"{compte}/fil/{fil}", piece,
            ))
    db.executemany(
        """INSERT INTO messages(account_id,folder_id,uidvalidity,uid,message_id,sender_address,
           sender_name,recipients,subject,sent_at,received_at,flags,size,has_attachments,
           snippet,thread_id,attachment_names)
           VALUES(?,?,1,?,?,?,?,?,?,?,?,'[]',1000,?,?,?,?)""",
        lettres,
    )
    db.executemany(
        """UPDATE message_search SET body=? WHERE rowid=(SELECT rowid FROM messages
           WHERE (account_id,folder_id,uidvalidity,uid)=(1,1,1,?))""",
        [(phrase(tirage, 80), uid) for uid in range(1, 80_001, 10)],
    )
    db.execute("COMMIT")
    db.execute("INSERT INTO message_search(message_search) VALUES('optimize')")
    db.close()


def mesurer(adresse, jeton):
    pire = 0.0
    for recherche in RECHERCHES:
        parametres = urllib.parse.urlencode(recherche)
        requete = urllib.request.Request(
            f"http://{adresse}/api/v1/search?{parametres}",
            headers={"Cookie": f"__Host-pli_session={jeton.hex()}"},
        )
        durees = []
        for _ in range(6):
            debut = time.perf_counter()
            with urllib.request.urlopen(requete, timeout=10) as reponse:
                resultats = json.load(reponse)["resultats"]
            durees.append(time.perf_counter() - debut)
            if not resultats:
                sys.exit(f"Aucun résultat pour {parametres}.")
        mesure = max(durees[1:])
        print(f"{mesure * 1000:7.1f} ms  {parametres}", flush=True)
        pire = max(pire, mesure)
    return pire


def main():
    if not SERVEUR.exists():
        sys.exit(f"Serveur release absent : {SERVEUR}")
    jeton = bytes([7]) * 32
    with tempfile.TemporaryDirectory() as dossier:
        environnement = {
            **os.environ,
            "WEBMAIL_LISTEN": "127.0.0.1:0",
            "WEBMAIL_DATA_DIR": dossier,
            "WEBMAIL_SECRET_KEY": os.urandom(32).hex(),
            "NO_COLOR": "1",
        }
        serveur = subprocess.Popen(
            [SERVEUR], env=environnement, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True,
        )
        try:
            annonce = serveur.stdout.readline()
            adresse = annonce.strip().rsplit("address=", 1)[-1]
            debut = time.perf_counter()
            garnir(Path(dossier) / "webmail.db", jeton)
            print(f"110 000 lettres indexées en {time.perf_counter() - debut:.1f} s", flush=True)
            pire = mesurer(adresse, jeton)
        finally:
            serveur.terminate()
            serveur.wait(timeout=10)
    if pire >= BUDGET:
        sys.exit(f"Première page en {pire * 1000:.0f} ms, au-delà de {BUDGET * 1000:.0f} ms.")
    print(f"Pire première page : {pire * 1000:.0f} ms, sous les {BUDGET * 1000:.0f} ms.")


if __name__ == "__main__":
    main()
