import { createSignal } from "solid-js";
import { ApiError, request } from "./api";
import type { CacheDisque } from "./cache";
import type { Pile } from "./piles";
import type { DestinationTri } from "./tri-api";

export type TypeOperation =
  | "etoile"
  | "sans_etoile"
  | "lu"
  | "non_lu"
  | "archiver"
  | "corbeille"
  | "restaurer"
  | "supprimer_definitivement"
  | "vider_dossier"
  | "deplacer"
  | "copier"
  | "vers_indesirables"
  | "sortir_des_indesirables"
  | "changer_destination"
  | "marquer_pile"
  | "retirer_pile";
type EtatCible = "en_attente" | "confirme" | "partiel" | "refuse" | "absent";

export interface Operation {
  id: string;
  type: TypeOperation;
  /** À vérifier : la messagerie a renuméroté le dossier sans que ses lettres puissent
   *  être rattachées. L’opération n’est jamais appliquée et l’affichage revient. */
  etat: "en_attente" | "confirmee" | "refusee" | "a_verifier";
  revision: number;
  resultats: { id: string; etat: EtatCible }[];
}

/** Action demandée : son type, la vue où ses cibles sont désignées et ces cibles. */
export interface Intention {
  type: TypeOperation;
  /** Sans vue, chaque cible désigne une lettre. */
  vue?: string;
  /** Fil des lettres visées une à une : il est relu après l’opération. */
  fil?: string;
  cibles: string[];
  /**
   * Dossier d’arrivée d’un déplacement ou d’une copie. Pour une restauration,
   * dossier des lettres dont l’origine est inconnue. Les Indésirables n’en demandent pas :
   * la messagerie annonce leur dossier, et une lettre en sort vers son origine.
   */
  destination?: number;
  /** Liste où lire désormais les fils d’un changement de destination. */
  vers?: DestinationTri;
  pile?: Pile;
}

/** Intention envoyée sous un identifiant stable, pas encore confirmée ni refusée. */
export interface EnAttente extends Intention {
  id: string;
}

/**
 * Reçoit les cibles confirmées et la révision du compte après l’écriture.
 * Corrige le cache sans attendre, puis rend la promesse de ses relectures.
 */
type Conclusion = (
  operation: EnAttente,
  confirmees: string[],
  revision: number,
) => Promise<unknown>;

/** Reçoit une intention rejouée et celles de ses cibles qu’elle n’a pas obtenues. */
export type Refus = (operation: EnAttente, cibles: string[]) => unknown;

// Le serveur accepte cent cibles par opération.
const LOT = 100;
const REPRISES = [300, 1200];
// Un lot encore en cours ou conservé hors ligne n’est ni refusé ni confirmé.
const EN_COURS = { refusees: [], nombre: 0 };

export function pause(duree: number) {
  return new Promise<void>((reprendre) => setTimeout(reprendre, duree));
}

/** Délai avant de relire un état en attente : il double jusqu’à cinq secondes. */
export function delaiDeReleve(tour: number) {
  return Math.min(300 * 2 ** tour, 5000);
}

// Une réponse du serveur autre qu’une panne ne changerait pas au rejeu.
function definitive(erreur: unknown) {
  return erreur instanceof ApiError && erreur.status < 500;
}

// Une session expirée n’a rien refusé : le serveur a pu enregistrer l’opération avant.
function expiree(erreur: unknown) {
  return erreur instanceof ApiError && erreur.status === 401;
}

export function creerOperations(
  conclure: Conclusion,
  patienter = pause,
  disque?: CacheDisque,
  requete = request,
  commencer?: (geste: Intention) => ((nombre: number) => void) | undefined,
) {
  const actives = new Set<string>();
  const [enAttente, publier] = createSignal<readonly EnAttente[]>([]);

  // Une réponse perdue se rattrape en renvoyant le même identifiant.
  async function envoyer(operation: EnAttente): Promise<Operation> {
    for (let essai = 0; ; essai++) {
      try {
        const reponse = await requete("/operations", "POST", operation);
        return await reponse.json();
      } catch (erreur) {
        if (definitive(erreur) || essai === REPRISES.length) throw erreur;
        await patienter(REPRISES[essai]);
      }
    }
  }

  async function suivre(recue: Operation): Promise<Operation> {
    let operation = recue;
    for (let tour = 0; operation.etat === "en_attente"; tour++) {
      await patienter(delaiDeReleve(tour));
      try {
        const reponse = await requete(`/operations/${operation.id}`);
        operation = await reponse.json();
      } catch (erreur) {
        // Une coupure passagère laisse l’opération en attente.
        if (definitive(erreur)) throw erreur;
      }
    }
    return operation;
  }

  async function etatOuEnvoi(
    operation: EnAttente,
    reprise: boolean,
  ): Promise<Operation> {
    if (reprise) {
      try {
        return await (await requete(`/operations/${operation.id}`)).json();
      } catch (erreur) {
        if (!(erreur instanceof ApiError && erreur.status === 404))
          throw erreur;
      }
    }
    return envoyer(operation);
  }
  async function executer(operation: EnAttente, reprise = false) {
    if (reprise && actives.has(operation.id)) return EN_COURS;
    actives.add(operation.id);
    disque?.ecrire("operation", operation.id, operation);
    publier((file) => [
      ...(reprise ? file.filter((o) => o.id !== operation.id) : file),
      operation,
    ]);
    let confirmees: string[] = [];
    let revision = 0;
    try {
      const recue = await etatOuEnvoi(operation, reprise);
      revision = recue.revision;
      const resultat = await suivre(recue);
      confirmees = resultat.resultats
        .filter((resultat) => resultat.etat === "confirme")
        .map((resultat) => resultat.id);
    } catch (erreur) {
      // Sur appareil de confiance, une réponse perdue ou une session expirée laisse
      // l’intention dans la file : elle se rejoue après la reconnexion.
      if (disque && (!definitive(erreur) || expiree(erreur))) {
        actives.delete(operation.id);
        return EN_COURS;
      }
    }
    actives.delete(operation.id);
    disque?.retirer("operation", operation.id);
    const relectures = conclure(operation, confirmees, revision);
    publier((file) => file.filter((autre) => autre !== operation));
    await relectures;
    return {
      refusees: operation.cibles.filter((id) => !confirmees.includes(id)),
      nombre: confirmees.length,
    };
  }

  /** Applique localement, envoie, puis confirme ou annule. Rend les cibles refusées. */
  async function lancer(intention: Intention): Promise<string[]> {
    const terminer = commencer?.(intention);
    const lots = [];
    for (let debut = 0; debut < intention.cibles.length; debut += LOT)
      lots.push(
        executer({
          ...intention,
          id: crypto.randomUUID(),
          cibles: intention.cibles.slice(debut, debut + LOT),
        }),
      );
    const bilans = await Promise.all(lots);
    terminer?.(bilans.reduce((n, bilan) => n + bilan.nombre, 0));
    return bilans.flatMap((bilan) => bilan.refusees);
  }

  /**
   * Le rattrapage appelle cette méthode seulement après la comparaison avec le serveur.
   * Les cibles qu’une intention rejouée n’a pas obtenues sont confiées à `refusee`.
   */
  function reprendre(refusee: Refus = () => {}) {
    const attentes = disque?.toutes<EnAttente>("operation") ?? [];
    for (const [, operation] of attentes)
      void executer(operation, true).then((bilan) => {
        if (bilan.refusees.length) void refusee(operation, bilan.refusees);
      });
  }
  return { enAttente, lancer, reprendre };
}
export type Operations = ReturnType<typeof creerOperations>;
