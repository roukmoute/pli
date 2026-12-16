"""Mesure, sur une messagerie du banc, le peuplement, le comptage et la lecture d’un jeu.

Usage : python3 bench/jeux_imap.py 100k --serveur dovecot

La lecture va chercher l’en-tête Message-ID du dernier message d’INBOX, d’abord dans le
délai normal du client de recette (30 s), puis sans limite pratique si ce délai ne suffit
pas : la durée réelle du serveur reste ainsi connue. Le résultat va dans
`target/jeux-imap/<serveur>-<jeu>.json` ; le banc s’arrête à la fin.
"""

import argparse
import json
import os
import platform
import re
import socket
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from time import monotonic

from seed import SERVEURS, SIZES, connect, count_inbox, fill, message_id, require_ok

DELAI_NORMAL = 30
DELAI_PATIENT = 1800
RACINE = Path(__file__).resolve().parent.parent


def message_id_lu(reponse):
    """L’identifiant de la réponse à un FETCH de l’en-tête Message-ID, ou None."""
    for partie in reponse:
        if isinstance(partie, tuple):
            trouve = re.search(rb"^Message-ID:\s*(<[^>]+>)", partie[1], re.I | re.M)
            if trouve:
                return trouve.group(1).decode()
    return None


def lire_dernier(port, numero, delai):
    """Durée, en secondes, de la lecture de l’en-tête du message `numero` d’INBOX."""
    with connect(port, timeout=delai) as boite:
        debut = monotonic()
        require_ok(boite.select("INBOX", readonly=True))
        reponse = require_ok(
            boite.fetch(str(numero), "(BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"))
        return monotonic() - debut, message_id_lu(reponse)


def lecture(port, numero, attendu):
    mesure = {"delai_normal_s": DELAI_NORMAL}
    try:
        duree, lu = lire_dernier(port, numero, DELAI_NORMAL)
        mesure.update(dans_le_delai=True, duree_s=round(duree, 3))
    except (TimeoutError, socket.timeout):
        duree, lu = lire_dernier(port, numero, DELAI_PATIENT)
        mesure.update(dans_le_delai=False, duree_s=round(duree, 3))
    if lu != attendu:
        raise RuntimeError(f"Le dernier message porte {lu}, {attendu} attendu")
    return mesure


def releve_serveur(port):
    """Accueil, capacités et identité annoncés par la messagerie."""
    with connect(port) as boite:
        # imaplib garde aussi les capacités annoncées par la réponse au login.
        capacites = sorted(set(b" ".join(require_ok(boite.capability())).decode().split()))
        identite = None
        if "ID" in capacites:
            boite.xatom("ID", "NIL")
            identite = [i.decode() for i in boite.untagged_responses.pop("ID", [])]
        return {"accueil": boite.welcome.decode(errors="replace"), "capacites": capacites,
                "identite": identite}


def charge():
    return [round(valeur, 2) for valeur in os.getloadavg()]


def machine():
    modele = next((ligne.split(":", 1)[1].strip()
                   for ligne in Path("/proc/cpuinfo").read_text().splitlines()
                   if ligne.startswith("model name")), platform.processor())
    pages = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    return {"processeur": modele, "coeurs": os.cpu_count(),
            "memoire_gio": round(pages / 2**30), "noyau": platform.release()}


def image(serveur):
    config = json.loads(subprocess.check_output(serveur.compose("config", "--format", "json")))
    nom = config["services"][serveur.service]["image"]
    empreinte = subprocess.check_output(
        ["docker", "image", "inspect", "--format", "{{index .RepoDigests 0}}", nom], text=True)
    return {"nom": nom, "empreinte": empreinte.strip()}


def resume(r):
    lecture_ = r["lecture"]
    issue = "dans le délai" if lecture_["dans_le_delai"] else "hors délai"
    return (f"{r['serveur']} {r['jeu']} : peuplement {r['peuplement_s']} s, "
            f"comptage {r['comptage_s']} s, lecture {lecture_['duree_s']} s ({issue})")


def mesurer(nom, jeu, graine):
    serveur = SERVEURS[nom]
    nombre = SIZES[jeu]
    resultat = {"serveur": nom, "jeu": jeu, "graine": graine, "messages": nombre,
                "date": datetime.now(UTC).isoformat(timespec="seconds"),
                "machine": machine(), "charge_avant": charge()}
    port = serveur.demarrer()
    try:
        # Sur une machine neuve, l’image n’est là qu’une fois le service démarré.
        resultat["image"] = image(serveur)
        with connect(port) as boite:
            debut = monotonic()
            fill(boite, nombre, graine)
            resultat["peuplement_s"] = round(monotonic() - debut, 1)
        with connect(port, timeout=DELAI_PATIENT) as boite:
            debut = monotonic()
            total = count_inbox(boite)
            resultat["comptage_s"] = round(monotonic() - debut, 3)
        if total != nombre:
            raise RuntimeError(f"INBOX contient {total} messages, {nombre} attendus")
        resultat["lecture"] = lecture(port, nombre, message_id(graine, nombre))
        resultat["releve"] = releve_serveur(port)
        resultat["charge_apres"] = charge()
    finally:
        serveur.arreter()
    return resultat


def isoler():
    """Un projet Compose et des ports à cette mesure, comme bench/avec-greenmail.sh."""
    os.environ.setdefault("COMPOSE_PROJECT_NAME", f"pli-jeux-{os.getpid()}")
    # Seule la messagerie mesurée démarre, même si le shell active Dex par COMPOSE_PROFILES.
    os.environ.pop("COMPOSE_PROFILES", None)
    for variable in ("PLI_BENCH_IMAP_PORT", "PLI_BENCH_IMAPS_PORT", "PLI_BENCH_SMTP_PORT",
                     "PLI_BENCH_SMTPS_PORT", "PLI_BENCH_API_PORT", "PLI_BENCH_DOVECOT_PORT"):
        os.environ.setdefault(variable, "0")


def main():
    isoler()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jeu", choices=SIZES)
    parser.add_argument("--serveur", choices=SERVEURS, default="greenmail")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    resultat = mesurer(args.serveur, args.jeu, args.seed)
    dossier = RACINE / "target/jeux-imap"
    dossier.mkdir(parents=True, exist_ok=True)
    chemin = dossier / f"{args.serveur}-{args.jeu}.json"
    chemin.write_text(json.dumps(resultat, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(resume(resultat))
    print(f"Détail : {chemin.relative_to(RACINE)}")


if __name__ == "__main__":
    main()
