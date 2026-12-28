import { createSignal } from "solid-js";
import type { CleLibelle } from "../i18n";
import type { Intention } from "./operations";

type Geste = Pick<Intention, "type" | "pile" | "fil">;
export type Bilan =
  | { avis: CleLibelle }
  | (Pick<Geste, "type" | "pile"> & {
      message: boolean;
      nombre: number;
    });

/** Une seule confirmation par geste, même réparti entre plusieurs boîtes ou lots. */
export function creerConfirmations() {
  const [derniere, afficher] = createSignal<Bilan>();
  let dernierGeste: object | undefined;
  function preparer() {
    const tour = {};
    dernierGeste = tour;
    afficher(undefined);
    return (bilan: Bilan) => {
      if (tour === dernierGeste) afficher(bilan);
    };
  }
  function commencer({ type, pile, fil }: Geste) {
    const confirmer = preparer();
    return (nombre: number) => {
      if (nombre > 0)
        confirmer({ type, pile, message: fil !== undefined, nombre });
    };
  }
  return { commencer, preparer, derniere, effacer: () => afficher(undefined) };
}

export type Confirmations = ReturnType<typeof creerConfirmations>;
