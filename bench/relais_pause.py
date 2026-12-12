"""Relais TCP de recette devant l’IMAPS de GreenMail. Il transmet chaque octet tel quel, le
chiffrement restant de bout en bout. Sur l’ordre « pause », lu sur son entrée, il coupe les
connexions ouvertes et ferme aussitôt les nouvelles ; sur « reprise », il transmet de
nouveau. Il annonce son port, puis répond « ok <ordre> » à chaque ordre."""

import asyncio
import sys

from screener import HOST, IMAPS


class Relais:
    def __init__(self):
        self.en_pause = False
        self.connexions = set()

    async def servir(self, client, vers_client):
        if self.en_pause:
            vers_client.close()
            return
        try:
            serveur, vers_serveur = await asyncio.open_connection(HOST, IMAPS)
        except OSError:
            vers_client.close()
            return
        paire = (vers_client, vers_serveur)
        self.connexions.add(paire)

        async def copier(source, destination):
            try:
                while donnees := await source.read(65536):
                    destination.write(donnees)
                    await destination.drain()
            except (ConnectionError, OSError):
                pass
            finally:
                destination.close()

        try:
            await asyncio.gather(copier(client, vers_serveur), copier(serveur, vers_client))
        finally:
            self.connexions.discard(paire)

    def couper(self):
        for vers_client, vers_serveur in list(self.connexions):
            vers_client.close()
            vers_serveur.close()
        self.connexions.clear()


async def principal():
    relais = Relais()
    serveur = await asyncio.start_server(relais.servir, HOST, 0)
    print(serveur.sockets[0].getsockname()[1], flush=True)
    entree = asyncio.StreamReader()
    await asyncio.get_running_loop().connect_read_pipe(
        lambda: asyncio.StreamReaderProtocol(entree), sys.stdin
    )
    while ligne := await entree.readline():
        ordre = ligne.decode().strip()
        if ordre == "pause":
            relais.en_pause = True
            relais.couper()
        elif ordre == "reprise":
            relais.en_pause = False
        print(f"ok {ordre}", flush=True)
    serveur.close()


if __name__ == "__main__":
    asyncio.run(principal())
