import { ApiError } from "./api";
import type { Changements } from "./evenements";

interface Reprise {
  depart: () => Promise<number>;
  changements: (depuis: number) => Promise<Changements>;
  appliquer: (lot: Changements) => void | Promise<void>;
  instantane: () => Promise<number>;
  confirmer: (revision: number) => void;
  horsLigne: (valeur: boolean) => void;
}

export function delaiReconnexion(essai: number) {
  return Math.min(30000, 500 * 2 ** Math.min(essai, 6));
}

/** Une lecture à la fois. Les annonces rapides ou dupliquées se rejoignent. */
export function creerRattrapage(r: Reprise) {
  let actuelle: number | undefined;
  let demandee: number | undefined;
  let enCours: Promise<void> | undefined;
  let relance = false;
  let fermee = false;
  let essai = 0;
  let minuterie: number | undefined;

  async function relever(cible?: number) {
    const depuis = actuelle ?? (await r.depart());
    if (fermee) return;
    if (cible !== undefined && cible <= depuis && actuelle !== undefined)
      return;
    let revision = depuis;
    if (cible !== depuis) {
      try {
        const lot = await r.changements(depuis);
        if (fermee) return;
        await r.appliquer(lot);
        revision = lot.revision;
      } catch (erreur) {
        if (!(erreur instanceof ApiError && erreur.status === 410))
          throw erreur;
        revision = await r.instantane();
      }
    }
    if (fermee) return;
    actuelle = revision;
    essai = 0;
    r.horsLigne(false);
    r.confirmer(revision);
  }
  function recevoir(cible?: number): Promise<void> {
    if (fermee) return Promise.resolve();
    window.clearTimeout(minuterie);
    if (enCours) {
      demandee = cible;
      relance = true;
      return enCours;
    }
    enCours = relever(cible)
      .catch(() => {
        if (fermee) return;
        r.horsLigne(true);
        minuterie = window.setTimeout(
          () => void recevoir(),
          delaiReconnexion(essai++),
        );
      })
      .finally(() => {
        enCours = undefined;
        if (relance) {
          relance = false;
          void recevoir(demandee);
        }
      });
    return enCours;
  }
  return {
    recevoir,
    fermer() {
      fermee = true;
      relance = false;
      window.clearTimeout(minuterie);
    },
  };
}
