import type { conclureIndicateur } from "./indicateurs";
import type { Operations } from "./operations";
import type { Vue } from "./vues";

export const PILES = [
  {
    marque: "repondre_plus_tard",
    titre: "replyLater",
    action: "replyLater",
    court: "replyLaterShort",
    icone: "reponseDifferee",
    touche: "l",
    chemin: "/repondre-plus-tard",
  },
  {
    marque: "de_cote",
    titre: "setAside",
    action: "putAside",
    court: "putAsideShort",
    icone: "epingle",
    touche: "a",
    chemin: "/de-cote",
  },
] as const;
export type Pile = (typeof PILES)[number]["marque"];
/** Les fils de « Répondre plus tard », un par un, chacun avec sa réponse. */
export const CHEMIN_A_LA_SUITE = "/repondre-plus-tard/a-la-suite";

export function estPile(nom: string): nom is Pile {
  return PILES.some((p) => p.marque === nom);
}

export function cheminVue(vue: Vue) {
  return PILES.find((p) => p.marque === vue)?.chemin ?? `/${vue}`;
}

export function vueDuChemin(chemin: string): Vue {
  if (chemin === "/reception/boite") return "reception";
  return (
    PILES.find((p) => p.chemin === chemin)?.marque ?? (chemin.slice(1) as Vue)
  );
}

export function creerPiles(
  operations: Pick<Operations, "enAttente" | "lancer">,
) {
  return {
    marque(fil: string, actuelle?: Pile) {
      let valeur = actuelle;
      for (const o of operations.enAttente()) {
        if (!o.cibles.includes(fil)) continue;
        if (o.type === "marquer_pile") valeur = o.pile;
        if (o.type === "retirer_pile" && valeur === o.pile) valeur = undefined;
      }
      return valeur;
    },
    changer(vue: Vue, fil: string, pile: Pile, retirer: boolean) {
      return operations.lancer({
        type: retirer ? "retirer_pile" : "marquer_pile",
        vue,
        cibles: [fil],
        pile,
      });
    },
  };
}

export const conclurePile: typeof conclureIndicateur = (
  vues,
  lectures,
  operation,
) => {
  const relectures = [lectures.actualiserFils(operation.cibles)];
  for (const [vue, { source }] of vues) {
    if ((vue === "reception" || estPile(vue)) && source.valeur())
      relectures.push(source.recharger());
  }
  return Promise.all(relectures);
};
