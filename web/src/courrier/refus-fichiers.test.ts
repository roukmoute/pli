import { expect, it } from "vitest";
import { ApiError } from "../sync/api";
import { messageMesFichiers } from "./refus-fichiers";

it("dit chaque refus de « Mes fichiers » par son message, et une panne sinon", () => {
  const refus = (code: string, details?: unknown) =>
    messageMesFichiers(new ApiError(409, code, "Refus.", details));
  expect(refus("quota_depasse", { necessaire: 5, libre: 2 })).toBe(
    "Espace insuffisant. Nécessaire : 5 o · libre : 2 o",
  );
  expect(refus("nom_pris")).toBe(
    "Ce dossier contient déjà une entrée de ce nom.",
  );
  expect(refus("nom_invalide")).toBe(
    "Un nom tient en 1 à 255 caractères, sans barre oblique.",
  );
  expect(refus("version_perimee")).toBe(
    "Cette entrée a changé entre-temps : la liste est relue.",
  );
  expect(messageMesFichiers(new ApiError(507, "disque_plein", "Plein."))).toBe(
    "Le serveur n’a plus de place pour ce fichier. Réessayez plus tard.",
  );
  const panne = "« Mes fichiers » est indisponible. Réessayez dans un instant.";
  expect(refus("dossier_introuvable")).toBe(panne);
  expect(messageMesFichiers(new Error("réseau"))).toBe(panne);
});
