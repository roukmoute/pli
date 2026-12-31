import { request } from "../sync/api";
import { donneesImage } from "../sync/lecture";

const limite = 20 * 1024 * 1024;

// Plafonner le travail déclenché par un seul clic sur une lettre très illustrée.
export async function chargerImages(
  id: string,
  numeros: ReadonlySet<number>,
  signal: AbortSignal,
  requete = request,
) {
  const images = new Map<number, string>();
  let volume = 0;
  const file = [...numeros].slice(0, 100);
  async function suivant() {
    while (!signal.aborted && volume < limite) {
      const numero = file.shift();
      if (numero === undefined) return;
      try {
        const reponse = await requete(
          `/messages/${encodeURIComponent(id)}/remote-images/${numero}`,
          "POST",
          null,
          signal,
        );
        const blob = await reponse.blob();
        volume += blob.size;
        if (volume > limite) return;
        images.set(numero, await donneesImage(blob));
      } catch {
        // Un échec ne provoque jamais un nouvel essai directement chez l’expéditeur.
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, suivant));
  return images;
}
