import { createSignal } from "solid-js";
import { type Indicateur, typeOperation } from "./indicateurs";
import type { TypeOperation } from "./operations";
import type { Pile } from "./piles";
import type { DestinationTri } from "./tri-api";

/**
 * Lance l’action sur ces cibles et rend celles que la messagerie n’a pas confirmées.
 * Le dossier accompagne une restauration dont l’origine est inconnue, la liste
 * un changement de destination, la pile un rangement dans une pile.
 */
type Lancer = (
  type: TypeOperation,
  ids: string[],
  dossier?: number,
  vers?: DestinationTri,
  pile?: Pile,
) => Promise<string[]>;

/** Actions qui font quitter leur liste aux fils. */
export type Depart =
  | "archiver"
  | "corbeille"
  | "restaurer"
  | "supprimer_definitivement"
  | "deplacer"
  | "vers_indesirables"
  | "sortir_des_indesirables"
  | "changer_destination";

export function creerSelection(lancer: Lancer) {
  const [choisis, choisir] = createSignal<ReadonlySet<string>>(new Set());
  const [echecs, signaler] = createSignal(0);
  const [vidageRefuse, refuserVidage] = createSignal(false);

  function cocher(ids: string[], valeur: boolean) {
    choisir((avant) => {
      const apres = new Set(avant);
      for (const id of ids) {
        if (valeur) apres.add(id);
        else apres.delete(id);
      }
      return apres;
    });
  }

  // Départ des plages : la dernière ligne cochée ou décochée une à une. Chaque plage
  // remplace la précédente sans toucher aux lignes cochées avant elle : reculer la réduit.
  let ancre: string | undefined;
  let plage: readonly string[] = [];
  let socle: ReadonlySet<string> = new Set();

  /** Coche ou décoche une ligne, qui devient le départ des plages suivantes. */
  function basculer(id: string, valeur: boolean) {
    ancre = id;
    plage = [];
    cocher([id], valeur);
  }

  /**
   * Coche, dans l’ordre de la liste, la plage qui va du départ jusqu’à `jusqua`. Sans
   * départ dans cette liste, `depart` en devient un.
   */
  function etendre(ordre: readonly string[], jusqua: string, depart = jusqua) {
    if (ancre === undefined || !ordre.includes(ancre)) {
      ancre = depart;
      plage = [];
    }
    if (plage.length === 0) socle = choisis();
    const [debut, fin] = [ordre.indexOf(ancre), ordre.indexOf(jusqua)].sort(
      (a, b) => a - b,
    );
    if (debut < 0) return;
    const precedente = plage;
    plage = ordre.slice(debut, fin + 1);
    choisir((avant) => {
      const apres = new Set(avant);
      for (const id of precedente) if (!socle.has(id)) apres.delete(id);
      for (const id of plage) apres.add(id);
      return apres;
    });
  }

  /** Vide la sélection ; la plage suivante part de zéro. */
  function aucun() {
    ancre = undefined;
    plage = [];
    choisir(new Set<string>());
  }

  // Le lot quitte la sélection dès le geste. Les fils refusés y reviennent pour réessayer.
  async function executer(lot: string[], envoyer: () => Promise<string[]>) {
    signaler(0);
    refuserVidage(false);
    cocher(lot, false);
    const refuses = new Set(await envoyer());
    cocher(
      lot.filter((id) => refuses.has(id)),
      true,
    );
    signaler((nombre) => nombre + refuses.size);
    return [...refuses];
  }

  async function marquer(
    ids: string[],
    indicateur: Indicateur,
    valeur: boolean,
  ) {
    if (!ids.length) return;
    // L’étoile ne touche pas à la sélection.
    const lot =
      indicateur === "lu" ? ids.filter((id) => choisis().has(id)) : [];
    await executer(lot, () => lancer(typeOperation(indicateur, valeur), ids));
  }

  /**
   * Les fils partent avec leur coche. Seuls les fils refusés, rendus à l’appelant,
   * sont proposés à la reprise.
   */
  async function partir(
    type: Depart,
    ids: string[],
    dossier?: number,
    vers?: DestinationTri,
  ) {
    if (!ids.length) return [];
    return executer(ids, () => lancer(type, ids, dossier, vers));
  }

  /** Range les fils dans une pile ; ils quittent la sélection, sauf les fils refusés. */
  async function empiler(ids: string[], pile: Pile) {
    if (!ids.length) return [];
    return executer(ids, () =>
      lancer("marquer_pile", ids, undefined, undefined, pile),
    );
  }

  /** Copie les fils vers le dossier. Ils restent dans leur liste, avec leur coche. */
  async function copier(ids: string[], dossier: number) {
    if (!ids.length) return [];
    return executer([], () => lancer("copier", ids, dossier));
  }

  /** Vide le dossier affiché. Un refus, même partiel, est annoncé. */
  async function vider(dossier: string) {
    signaler(0);
    refuserVidage(false);
    const refuses = await lancer("vider_dossier", [dossier]);
    refuserVidage(refuses.length > 0);
  }
  return {
    choisis,
    cocher,
    basculer,
    etendre,
    aucun,
    marquer,
    partir,
    empiler,
    copier,
    vider,
    echecs,
    vidageRefuse,
  };
}
export type Selection = ReturnType<typeof creerSelection>;
