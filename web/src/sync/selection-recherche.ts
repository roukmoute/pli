import { createSignal } from "solid-js";
import type { Intention } from "./operations";
import {
  type Demande,
  lireRecherche,
  type PageRecherche,
  type Recherche,
  reunionPartielle,
} from "./recherche";
import { creerSelection } from "./selection";
import type { Courrier } from "./vues";

type Acces = Pick<Courrier, "compte" | "appliquerRecherche">;

function perimetre(recherche: Recherche, courrier: Acces, demande: Demande) {
  const page = () => {
    const etat = recherche.etat();
    if (
      etat.statut === "pret" &&
      etat.demande === demande &&
      !etat.complement &&
      etat.page.compte === courrier.compte
    )
      return etat.page;
  };
  // Une opération porte sur les fils, y compris les réponses qui ne contiennent
  // pas la requête. « tri » seul est réservé à la vidange du sélecteur d’expéditeurs.
  async function agir(intention: Intention) {
    const vue =
      demande.tri || demande.perimetre === "tri"
        ? "recherche_tri"
        : "recherche";
    const refus = await courrier.appliquerRecherche({ ...intention, vue });
    const source = page();
    if (!source) return refus;
    const traites = new Set(intention.cibles);
    for (const id of refus) traites.delete(id);
    const { type, pile } = intention;
    if (type === "lu" || type === "non_lu") {
      recherche.corriger(demande, (lignes) =>
        lignes.map((ligne) =>
          traites.has(ligne.fil)
            ? { ...ligne, non_lu: type === "non_lu" }
            : ligne,
        ),
      );
    } else if (pile) {
      if (pile === "repondre_plus_tard" && demande.perimetre === "reception")
        recherche.corriger(demande, (lignes) =>
          lignes.filter((ligne) => !traites.has(ligne.fil)),
        );
    } else if (traites.size) {
      // La destination peut faire partie de la recherche. Le serveur recalcule
      // le dossier, l’extrait et le prochain curseur après le déplacement.
      await recherche.chercher(demande);
    }
    return refus;
  }
  return { page, agir };
}

async function filsDeLaRecherche(
  source: PageRecherche,
  demande: Demande,
  lire: typeof lireRecherche,
) {
  if (reunionPartielle(source)) throw new Error();
  const visibles = source.resultats.map((r) => r.fil);
  if (!source.curseur_suivant) return visibles;
  const selectionner = source.reunion?.lire || lire;
  const reponse = await selectionner(demande, undefined, true);
  if (
    !reponse.selection ||
    reponse.compte !== source.compte ||
    reponse.en_ligne !== source.en_ligne ||
    reponse.curseur_suivant
  )
    throw new Error();
  const tous = new Set(reponse.selection);
  if (!visibles.every((fil) => tous.has(fil))) throw new Error();
  return [...tous];
}

/** Une sélection indépendante par recherche. Changer les critères ou quitter
 * la page rend inoffensive une liste d’identifiants encore en vol. */
export function creerLotRecherche(
  recherche: Recherche,
  courrier: Acces,
  demande: Demande,
  lire = lireRecherche,
) {
  const { page, agir } = perimetre(recherche, courrier, demande);
  const [travail, occuper] = createSignal<"selection" | "action">();
  const [erreur, signaler] = createSignal(false);
  const [refus, signalerRefus] = createSignal(false);
  const [total, compter] = createSignal<number>();
  let tour = Symbol();
  let quitte = false;
  function disponible() {
    const etat = recherche.etat();
    return (
      !quitte &&
      !travail() &&
      etat.statut === "pret" &&
      etat.suite !== "en_cours" &&
      Boolean(page())
    );
  }
  const base = creerSelection(
    async (type, cibles, destination, _vers, pile) => {
      if (!disponible()) return cibles;
      signaler(false);
      occuper("action");
      compter(undefined);
      try {
        const echoues = await agir({ type, cibles, destination, pile });
        signalerRefus(Boolean(echoues.length));
        return echoues;
      } finally {
        occuper(undefined);
      }
    },
  );
  const selection = {
    ...base,
    aucun() {
      tour = Symbol();
      if (travail() === "selection") occuper(undefined);
      signaler(false);
      compter(undefined);
      signalerRefus(false);
      base.aucun();
    },
    basculer(id: string, valeur: boolean) {
      if (disponible()) base.basculer(id, valeur);
    },
    etendre(ordre: readonly string[], id: string, depart?: string) {
      if (disponible()) base.etendre(ordre, id, depart);
    },
  };
  async function tout() {
    const source = page();
    if (!source || !disponible()) return;
    const actuel = tour;
    signaler(false);
    occuper("selection");
    try {
      const fils = await filsDeLaRecherche(source, demande, lire);
      if (actuel !== tour || page() !== source) return;
      compter(fils.length);
      signalerRefus(false);
      base.aucun();
      base.cocher(fils, true);
    } catch {
      if (actuel === tour) signaler(true);
    } finally {
      if (actuel === tour) occuper(undefined);
    }
  }
  const nombre = () => base.choisis().size;
  const tous = () => {
    const source = page();
    if (!source || !nombre()) return false;
    return (
      nombre() === (source.curseur_suivant ? total() : source.resultats.length)
    );
  };
  return {
    selection,
    nombre,
    tous,
    tout,
    erreur,
    refus,
    travail,
    disponible,
    quitter() {
      quitte = true;
      tour = Symbol();
    },
  };
}

export type LotRecherche = ReturnType<typeof creerLotRecherche>;
