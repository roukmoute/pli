import { createSignal } from "solid-js";
import type { Copie } from "./cache";

export type Etat<T> =
  | { statut: "chargement" | "erreur" }
  | { statut: "pret"; valeur: T; perime: boolean; dateCache?: number };

export function ressource<T>(
  lire: (connue?: T) => Promise<T>,
  reunir: (connue: T, lue: T) => T = (_connue, lue) => lue,
  disque?: { copie?: Copie<T>; sauver: (v: T) => void },
) {
  let courant: Etat<T> = disque?.copie
    ? {
        statut: "pret",
        valeur: disque.copie.valeur,
        perime: true,
        dateCache: disque.copie.date,
      }
    : { statut: "chargement" };
  const [etat, notifier] = createSignal<Etat<T>>(courant);
  function publier(nouveau: Etat<T>) {
    courant = nouveau;
    notifier(nouveau);
    if (nouveau.statut === "pret" && !nouveau.perime)
      disque?.sauver(nouveau.valeur);
  }
  // Lecture directe : le signal ne rend la valeur écrite qu’après son vidage.
  function valeur() {
    return courant.statut === "pret" ? courant.valeur : undefined;
  }
  let enCours: Promise<void> | undefined;
  function charger(): Promise<void> {
    if (enCours) return enCours;
    const precedent = courant;
    if (precedent.statut === "erreur") publier({ statut: "chargement" });
    const lecture = lire(valeur())
      .then(
        (lue) => {
          if (enCours !== lecture) return;
          // La valeur a pu être complétée pendant la lecture.
          const connue = courant;
          publier({
            statut: "pret",
            valeur: connue.statut === "pret" ? reunir(connue.valeur, lue) : lue,
            perime: false,
          });
        },
        () => {
          if (enCours !== lecture) return;
          publier(
            precedent.statut === "pret"
              ? { ...precedent, perime: true }
              : { statut: "erreur" },
          );
        },
      )
      .finally(() => {
        if (enCours === lecture) enCours = undefined;
      });
    enCours = lecture;
    return lecture;
  }

  // Une réponse partie avant une écriture ne doit pas rétablir l’ancienne photographie.
  function corriger(maj: (valeur: T) => T, initial?: T) {
    const lectureSuspendue = enCours;
    enCours = undefined;
    const precedent = courant;
    if (precedent.statut === "pret")
      publier({ ...precedent, valeur: maj(precedent.valeur) });
    else if (initial !== undefined)
      publier({ statut: "pret", valeur: maj(initial), perime: false });
    else if (lectureSuspendue) void charger();
  }
  // Un complément garde la lecture en cours, qui le réunira à sa réponse.
  function completer(maj: (valeur: T) => T) {
    if (courant.statut === "pret")
      publier({ ...courant, valeur: maj(courant.valeur) });
  }
  // Valeur lue sur le serveur depuis la dernière invalidation.
  function aJour() {
    return courant.statut === "pret" && !courant.perime;
  }
  // Une valeur obtenue à part, comme un préchargement, remplace une copie périmée.
  function recevoir(lue: T) {
    if (!aJour()) publier({ statut: "pret", valeur: lue, perime: false });
  }
  function recharger() {
    enCours = undefined;
    return charger();
  }
  function invalider() {
    enCours = undefined;
    publier({ statut: "chargement" });
  }
  return {
    etat,
    valeur,
    aJour,
    charger,
    corriger,
    completer,
    recevoir,
    recharger,
    invalider,
  };
}
