"""Relais IMAPS de recette devant GreenMail qui journalise chaque commande et sa réponse
finale, par connexion, en lignes JSON sur sa sortie. La première ligne donne son port.

La première récupération d’un corps entier attend quatre secondes avant de partir, comme
une lettre longue à télécharger : plus qu’un lot d’indexation d’une boîte de dix mille
lettres, qui partirait pendant elle s’il n’attendait pas la fin de la lecture."""

import asyncio
import itertools
import json
import re
import ssl
import subprocess
import tempfile
import time
from pathlib import Path

from screener import HOST, IMAPS, tls_client

# Une ligne de réponse peut porter un long morceau de lettre.
LIMITE = 1 << 22
CORPS = re.compile(r"UID FETCH \d+ \(UID BODY\.PEEK\[\]\)")


def noter(**evenement):
    print(json.dumps(evenement, ensure_ascii=False), flush=True)


async def servir(dossier):
    cle, certificat = dossier / "relais.key", dossier / "relais.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
         "-noenc", "-subj", "/CN=localhost", "-days", "1", "-keyout", cle, "-out", certificat],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificat, cle)
    numeros = itertools.count(1)
    premiere = asyncio.Event()

    async def relayer(client, vers_client):
        numero = next(numeros)
        serveur, vers_serveur = await asyncio.open_connection(
            HOST, IMAPS, ssl=tls_client(), limit=LIMITE)
        attente = set()

        async def commandes():
            while ligne := await client.readline():
                etiquette, _, commande = ligne.decode("utf-8", "replace").rstrip("\r\n").partition(" ")
                attente.add(etiquette.encode())
                noter(c=numero, t=time.monotonic(), tag=etiquette, commande=commande)
                if CORPS.fullmatch(commande) and not premiere.is_set():
                    premiere.set()
                    await asyncio.sleep(4)
                vers_serveur.write(ligne)
                await vers_serveur.drain()

        async def reponses():
            while ligne := await serveur.readline():
                etiquette = ligne.split(b" ", 1)[0]
                if etiquette in attente:
                    attente.discard(etiquette)
                    noter(c=numero, t=time.monotonic(), tag=etiquette.decode(), fin=True)
                vers_client.write(ligne)
                await vers_client.drain()

        taches = [asyncio.create_task(commandes()), asyncio.create_task(reponses())]
        try:
            await asyncio.wait(taches, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for tache in taches:
                tache.cancel()
            await asyncio.gather(*taches, return_exceptions=True)
            vers_serveur.close()
            vers_client.close()

    async with await asyncio.start_server(relayer, HOST, 0, ssl=tls, limit=LIMITE) as serveur:
        print(serveur.sockets[0].getsockname()[1], flush=True)
        await serveur.serve_forever()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as dossier:
        asyncio.run(servir(Path(dossier)))
