import { request } from "../sync/api";
import { reseauContraint } from "../sync/prechargement";
import { type Demande, parametresDe } from "../sync/recherche";

/** Uniquement pour la page complète. Deux préchargements au plus pour la boîte,
 * même si la page contient beaucoup de résultats trouvés par IMAP. */
export function creerPassages(demande: Demande, compte: number) {
  const criteres = parametresDe(demande);
  const attente = new Set<() => Promise<void>>();
  let actifs = 0;
  function avancer() {
    if (actifs >= 2) return;
    const prochain = attente.values().next().value;
    if (!prochain) return;
    attente.delete(prochain);
    actifs++;
    void prochain().finally(() => {
      actifs--;
      avancer();
    });
  }

  return (
    ligne: HTMLElement,
    message: string,
    afficher: (texte: string) => void,
  ) => {
    if (reseauContraint()) return;
    if (
      !demande.requete &&
      !["texte", "aussi", "expression"].some((champ) => criteres.has(champ))
    )
      return;
    const arret = new AbortController();
    async function lire() {
      veille?.disconnect();
      try {
        const reponse = await request(
          `/messages/${encodeURIComponent(message)}/snippet?${criteres}`,
          "GET",
          undefined,
          arret.signal,
          compte,
        );
        const texte: unknown = await reponse.json();
        if (
          !arret.signal.aborted &&
          typeof texte === "string" &&
          texte.trim()
        ) {
          afficher(texte);
        }
      } catch {
        // Hors ligne, lettre lourde ou disparue : garder le résultat et l’extrait initial.
      }
    }

    function programmer(visible: boolean) {
      if (!visible) return void attente.delete(lire);
      attente.add(lire);
      avancer();
    }
    const veille =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entrees) => {
            programmer(entrees.at(-1)?.isIntersecting === true);
          });
    if (veille) veille.observe(ligne);
    else programmer(true);
    return () => {
      veille?.disconnect();
      attente.delete(lire);
      arret.abort();
    };
  };
}
