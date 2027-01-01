import { actionsUnifiees, cle } from "./actions-unifiees";
import type { Intention } from "./operations";
import {
  type Demande,
  lireRecherche,
  type PageRecherche,
  type Perimetre,
  type Resultat,
} from "./recherche";
import { type BoiteLiee, lireComptes } from "./session";
import type { Courrier } from "./vues";

// Les dossiers numérotés, les favoris et le tri appartiennent à une seule boîte.
export function reunissable(perimetre: Perimetre) {
  return [
    "reception",
    "flux",
    "justificatifs",
    "de_cote",
    "repondre_plus_tard",
    "tout",
  ].includes(perimetre);
}

type Lot = { boite: BoiteLiee; page: PageRecherche };

function bilan(compte: number, lots: Lot[]) {
  const couverture = { import_en_cours: false, lettres: 0, textes: 0 };
  const modele = lots.find((lot) => lot.boite.id === compte);
  if (!modele) throw new Error();
  let en_ligne = modele.page.en_ligne;
  for (const { page } of lots) {
    couverture.import_en_cours ||= page.couverture.import_en_cours;
    couverture.lettres += page.couverture.lettres;
    couverture.textes += page.couverture.textes;
    if (page.en_ligne === "indisponible") en_ligne = "indisponible";
  }
  return { ...modele.page, couverture, en_ligne };
}

function identifier(boite: BoiteLiee, r: Resultat) {
  return {
    ...r,
    source: { boite, original: r.fil },
    fil: cle(boite.id, r.fil),
  };
}

/** Chaque boîte garde son curseur serveur. Seules les lignes consommées dans
 * la page commune sont retirées des lots, même à date égale ou après un échec. */
function fusionner(
  compte: number,
  demande: Demande,
  lots: Lot[],
): PageRecherche {
  const taille = demande.taille || 30;
  const lignes = lots.flatMap(({ boite, page }) =>
    page.resultats.map((r) => identifier(boite, r)),
  );
  const resultats = lignes.sort((a, b) => b.date - a.date).slice(0, taille);
  const servis = new Set(resultats.map((r) => r.fil));
  const reste = lots.map(({ boite, page }) => ({
    boite,
    page: {
      ...page,
      resultats: page.resultats.filter(
        (r) => !servis.has(cle(boite.id, r.fil)),
      ),
    },
  }));
  const suite = reste.some(
    ({ page }) => page.resultats.length || page.curseur_suivant,
  );

  async function completer({ boite, page }: Lot) {
    if (!page.curseur_suivant || page.resultats.length >= taille)
      return { boite, page };
    const suivante = await lireRecherche(
      demande,
      page.curseur_suivant,
      false,
      boite.id,
    );
    if (suivante.en_ligne !== page.en_ligne) throw new Error();
    return {
      boite,
      page: {
        ...suivante,
        resultats: [...page.resultats, ...suivante.resultats],
      },
    };
  }
  async function selectionner({ boite, page }: Lot) {
    const reponse = await lireRecherche(demande, undefined, true, boite.id);
    if (
      !reponse.selection ||
      reponse.curseur_suivant ||
      reponse.en_ligne !== page.en_ligne
    )
      throw new Error();
    return reponse.selection.map((id) => cle(boite.id, id));
  }

  const commun = bilan(compte, lots);
  return {
    ...commun,
    resultats,
    curseur_suivant: suite ? resultats[resultats.length - 1].fil : null,
    reunion: {
      boites: lots.map((lot) => lot.boite),
      async lire(_demande, _curseur, selection) {
        if (selection) {
          const ids = await Promise.all(lots.map(selectionner));
          return {
            ...commun,
            resultats: [],
            selection: ids.flat(),
            curseur_suivant: null,
          };
        }
        return fusionner(
          compte,
          demande,
          await Promise.all(reste.map(completer)),
        );
      },
    },
  };
}

/** Si une boîte manque, ne jamais présenter une réponse partielle comme vide. */
export function lecteurRecherche(compte: number): typeof lireRecherche {
  return async (demande, curseur) => {
    if (!demande.reunie) return lireRecherche(demande, curseur);
    const { boites } = await lireComptes();
    const lots = await Promise.all(
      boites.map(async (boite) => ({
        boite,
        page: await lireRecherche(demande, undefined, false, boite.id),
      })),
    );
    return fusionner(compte, demande, lots);
  };
}

/** Même répartition et même confirmation unique que dans la liste réunie. */
export function appliquerEnsemble(
  courrier: Courrier,
  boites: BoiteLiee[],
  intention: Intention,
  actualiser: () => Promise<void>,
) {
  const actions = actionsUnifiees(
    actualiser,
    () => boites,
    undefined,
    intention.vue,
    courrier.confirmations.commencer,
  );
  const { type, cibles, destination, vers, pile } = intention;
  return actions.lancer(type, cibles, destination, vers, pile);
}
