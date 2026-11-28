import { expect, it } from "vitest";
import catalogue from "../../tests/dossiers.json";
import type { Dossier } from "../sync";
import type { Etat } from "../sync/ressource";
import { nomDossier } from "./noms";

const { inbox, atelier, envoyes, archives, corbeille, reclames } =
  catalogue as Record<string, Dossier>;
const pret = (valeur: Dossier[]): Etat<Dossier[]> => ({
  statut: "pret",
  valeur,
  perime: false,
});

it("donne à chaque dossier à rôle le nom d’usage du menu, quel que soit son nom dans la messagerie", () => {
  const brouillons: Dossier = {
    ...atelier,
    id: 30,
    path: "Entwürfe",
    role: "drafts",
  };
  const envoi: Dossier = { ...envoyes, path: "Gesendet" };
  const classement: Dossier = { ...archives, path: "Archiv" };
  const roles = [inbox, brouillons, envoi, classement, corbeille, reclames];
  const tous = pret([atelier, ...roles]);
  expect(roles.map((dossier) => nomDossier(tous, dossier))).toEqual([
    "Réception",
    "Brouillons",
    "Envoyés",
    "Archives",
    "Corbeille",
    "Indésirables",
  ]);
  // Un dossier personnel garde le nom que lui donne la messagerie.
  expect(nomDossier(tous, atelier)).toBe("Atelier");
});

it("réserve le nom d’usage au premier dossier du rôle, celui que le menu ouvre", () => {
  const ancienne: Dossier = { ...corbeille, id: 31, path: "Trash" };
  const tous = pret([inbox, corbeille, ancienne]);
  expect(nomDossier(tous, corbeille)).toBe("Corbeille");
  expect(nomDossier(tous, ancienne)).toBe("Trash");
});

it("garde le nom de la messagerie tant que le catalogue ne dit pas qui tient le rôle", () => {
  expect(nomDossier({ statut: "chargement" }, corbeille)).toBe("Papierkorb");
  expect(nomDossier({ statut: "erreur" }, corbeille)).toBe("Papierkorb");
  // Absent du catalogue reçu : rien ne dit qu’il tient ce rôle.
  expect(nomDossier(pret([inbox, atelier]), corbeille)).toBe("Papierkorb");
  expect(nomDossier(pret([]), atelier)).toBe("Atelier");
});
