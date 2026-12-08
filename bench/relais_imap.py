"""Relais IMAPS de recette devant GreenMail.

Au premier UID MOVE, une nouvelle lettre arrive dans la Réception juste avant le
déplacement. Le premier UID STORE qui pose une étoile est retenu jusqu’à l’ordre
« couper » lu sur l’entrée standard : la connexion tombe alors sans que la commande ait
atteint la messagerie."""

import asyncio
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path

from screener import HOST, IMAPS, deliver, tls_client


async def servir(dossier, adresse):
    cle, certificat = dossier / "relais.key", dossier / "relais.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
         "-noenc", "-subj", "/CN=localhost", "-days", "1", "-keyout", cle, "-out", certificat],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificat, cle)
    deplacement = asyncio.Event()
    etoile = asyncio.Event()
    coupure = asyncio.Event()

    async def ordres():
        boucle = asyncio.get_running_loop()
        while ligne := await boucle.run_in_executor(None, sys.stdin.readline):
            if ligne.strip() == "couper":
                coupure.set()

    async def commandes(client, vers_serveur):
        while ligne := await client.readline():
            majuscules = ligne.upper()
            if b" UID MOVE " in majuscules and not deplacement.is_set():
                deplacement.set()
                await asyncio.to_thread(deliver, adresse, ["Arrivée pendant le déplacement"])
                print("livré", flush=True)
            if (b" UID STORE " in majuscules and b"+FLAGS" in majuscules
                    and b"\\FLAGGED" in majuscules and not etoile.is_set()):
                etoile.set()
                print("retenu", flush=True)
                await coupure.wait()
                return
            vers_serveur.write(ligne)
            await vers_serveur.drain()

    async def reponses(serveur, vers_client):
        while ligne := await serveur.readline():
            vers_client.write(ligne)
            await vers_client.drain()

    async def relayer(client, vers_client):
        serveur, vers_serveur = await asyncio.open_connection(HOST, IMAPS, ssl=tls_client())
        taches = [asyncio.create_task(commandes(client, vers_serveur)),
                  asyncio.create_task(reponses(serveur, vers_client))]
        try:
            await asyncio.wait(taches, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for tache in taches:
                tache.cancel()
            await asyncio.gather(*taches, return_exceptions=True)
            vers_serveur.close()
            vers_client.close()

    lecture = asyncio.create_task(ordres())
    async with await asyncio.start_server(relayer, HOST, 0, ssl=tls) as serveur:
        print(serveur.sockets[0].getsockname()[1], flush=True)
        await serveur.serve_forever()
    lecture.cancel()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as dossier:
        asyncio.run(servir(Path(dossier), sys.argv[1]))
