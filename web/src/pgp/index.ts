/**
 * OpenPGP.js et les opérations qui l’utilisent, chargés à la première demande. Le reste du
 * webmail n’importe que ce point d’entrée, jamais `./moteur` directement.
 */
export const moteur = () => import("./moteur");

/** Empreinte par groupes de quatre, plus lisible à comparer. */
export const empreinteLisible = (empreinte: string) =>
  empreinte.match(/.{1,4}/g)?.join(" ") ?? "";
export type { CleLue, EtatSignature } from "./moteur";
