import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { brouillonsDe } from "./brouillons-api";
import { creerEnvoi } from "./envoi";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it("garde la boîte du fil pour le brouillon, les pièces, le départ et le suivi", async () => {
  const appels: string[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    appels.push(
      new Headers(options.headers).get("X-Pli-Compte") +
        " " +
        options.method +
        " " +
        url,
    );
    return Response.json({
      id: "op",
      etat: url.endsWith("cancel") ? "annule" : "en_attente",
    });
  });
  const contenu = {
    objet: "Le concert",
    texte: "Entendu",
    html: "",
    destinataires: {
      to: [{ address: "lea@recette.test", name: null }],
      cc: [],
      bcc: [],
    },
  };
  const boite = brouillonsDe(27);
  await boite.preparer("lettre", "reply", "b");
  await boite.lire("b");
  await boite.enregistrer("b", 1, contenu);
  await boite.envoyerMorceau(
    "b",
    { id: "f", nom: "p", type: "text/plain", taille: 1 },
    new Blob(["x"]),
    0,
  );
  await boite.retirerPiece("b", "f");
  const envoi = creerEnvoi({
    compte: 27,
    id: () => "b",
    contenu: () => contenu,
    piecesPretes: () => true,
    enregistrer: async () => ({ id: "b", version: 2 }),
    classer: () => {},
  });
  await envoi.envoyer({ sortirDeLaPile: true });
  flush();
  const operation = JSON.parse(
    sessionStorage.getItem("pli.envoi.27.b") ?? "null",
  ).operation;
  await envoi.verifier();
  await envoi.annuler();
  envoi.arreter();
  await boite.abandonner("b");
  expect(appels).toEqual([
    "27 POST /api/v1/messages/lettre/reply",
    "27 GET /api/v1/drafts/b",
    "27 PUT /api/v1/drafts/b",
    "27 POST /api/v1/drafts/b/attachments",
    "27 DELETE /api/v1/drafts/b/attachments/f",
    "27 POST /api/v1/drafts/b/send",
    `27 GET /api/v1/sends/${operation}`,
    `27 POST /api/v1/sends/${operation}/cancel`,
    "27 DELETE /api/v1/drafts/b",
  ]);
});
