/**
 * OpenPGP.js et les opérations qui l’utilisent, chargés à la première demande. Le reste du
 * webmail n’importe que ce point d’entrée, jamais `./moteur` directement.
 */
export const moteur = () => import("./moteur");
export type { CleLue, EtatSignature } from "./moteur";
