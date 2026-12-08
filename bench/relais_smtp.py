"""Relais SMTPS de recette devant GreenMail. Il refuse chaque destinataire « refuse-… » et,
après la lettre d’un destinataire « coupure-… », coupe la connexion sans transmettre
l’acceptation du serveur."""

import asyncio
import ssl
import subprocess
import tempfile
from pathlib import Path

from screener import HOST, SMTPS, tls_client


async def reponse(serveur):
    """Réponse complète du serveur, sur une ou plusieurs lignes."""
    texte = b""
    while ligne := await serveur.readline():
        texte += ligne
        if ligne[3:4] != b"-":
            break
    return texte


async def relayer(client, vers_client):
    serveur, vers_serveur = await asyncio.open_connection(HOST, SMTPS, ssl=tls_client())
    try:
        vers_client.write(await reponse(serveur))
        await vers_client.drain()
        coupure = False
        while commande := await client.readline():
            majuscules = commande.upper()
            if majuscules.startswith(b"RCPT TO:<REFUSE-"):
                vers_client.write(b"550 5.1.1 Boite inconnue\r\n")
                await vers_client.drain()
                continue
            if majuscules.startswith(b"MAIL FROM:"):
                coupure = False
            if majuscules.startswith(b"RCPT TO:<COUPURE-"):
                coupure = True
            vers_serveur.write(commande)
            await vers_serveur.drain()
            retour = await reponse(serveur)
            if majuscules.startswith(b"DATA") and retour.startswith(b"354"):
                vers_client.write(retour)
                await vers_client.drain()
                while (ligne := await client.readline()) not in (b".\r\n", b""):
                    vers_serveur.write(ligne)
                vers_serveur.write(b".\r\n")
                await vers_serveur.drain()
                retour = await reponse(serveur)
                if coupure:
                    # Le serveur a pris la lettre, mais le webmail n’en saura rien.
                    print("coupure", flush=True)
                    return
            vers_client.write(retour)
            await vers_client.drain()
    finally:
        vers_serveur.close()
        vers_client.close()


async def servir(dossier):
    cle, certificat = dossier / "relais.key", dossier / "relais.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
         "-noenc", "-subj", "/CN=localhost", "-days", "1", "-keyout", cle, "-out", certificat],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificat, cle)
    async with await asyncio.start_server(relayer, HOST, 0, ssl=tls) as serveur:
        print(serveur.sockets[0].getsockname()[1], flush=True)
        await serveur.serve_forever()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as dossier:
        asyncio.run(servir(Path(dossier)))
