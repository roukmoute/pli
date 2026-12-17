import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import receptionVide from "../../tests/reception-vide.json";
import App from "../App";
import type { Brouillon, PieceJointe } from "../sync/brouillons-api";
import { MORCEAU } from "../sync/pieces";

ouvrirLesDialogues();

// jsdom ne calcule pas le texte affiché d’un élément.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "innerText", {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent;
    },
  });
});
afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "innerText");
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

const A = "0190a1b2-0000-7000-8000-0000000000a5";

function fichier(nom: string, taille: number, type = "application/pdf") {
  return new File([new Uint8Array(taille)], nom, { type });
}

function brouillon(pieces: PieceJointe[]): Brouillon {
  return {
    id: A,
    version: 2,
    identite: "noa@recette.test",
    nom_identite: "",
    format: "html",
    destinataires: { to: [], cc: [], bcc: [] },
    objet: "Plan d’été",
    texte: "Bonjour",
    html: "<p>Bonjour</p>",
    modifie: 1764374400,
    depot: "depose",
    en_reponse_a: null,
    references: [],
    origine: null,
    pieces_reprises: [],
    pieces,
  };
}

interface Demande {
  methode: string;
  chemin: string;
  piece?: string;
  position?: number;
  octets?: number;
  version?: number;
}

// Faux serveur : il reçoit les morceaux, tient le compte de chaque pièce et note
// chaque écriture. Les morceaux attendent le test quand `retenir` est vrai.
function ouvrir(route: string, connu?: Brouillon, kdrive?: object) {
  window.history.replaceState(null, "", route);
  const serveur = {
    brouillons: new Map(connu ? [[connu.id, connu]] : []),
    demandes: [] as Demande[],
    retenir: false,
    portes: [] as (() => void)[],
    /** Réponse imposée au prochain morceau ou au prochain retrait. */
    refus: [] as { statut: number; corps: object | null }[],
    tailleMax: 25 * 1024 * 1024,
  };
  const erreur = (statut: number, corps: object | null) =>
    corps
      ? Response.json(corps, { status: statut })
      : new Response("trop gros", { status: statut });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const chemin = String(url).replace("/api/v1", "");
      const methode = init?.method || "GET";
      if (chemin === "/session")
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      if (chemin === "/views/reception") return Response.json(receptionVide);
      if (chemin === "/folders") return Response.json({ folders: [] });
      // kDrive, lié ou non selon le test, ne contient qu’un fichier à sa racine.
      if (chemin === "/kdrive")
        return kdrive
          ? Response.json(kdrive)
          : erreur(404, { code: "not_found", message: "x" });
      if (chemin.startsWith("/kdrive/files"))
        return Response.json({
          elements: [
            {
              id: 4,
              nom: "notes.txt",
              dossier: false,
              taille: 16,
              media: "text/plain",
              signale: false,
            },
          ],
          suite: null,
        });
      const depuisKdrive = chemin.match(
        /^\/drafts\/([^/]+)\/attachments\/kdrive$/,
      );
      if (depuisKdrive) {
        const { piece, fichier: id } = JSON.parse(String(init?.body));
        serveur.demandes.push({ methode, chemin, piece, octets: id });
        const jointe: PieceJointe = {
          id: piece,
          nom: "notes.txt",
          type: "text/plain",
          taille: 16,
          recu: 16,
          etat: "complete",
        };
        const cible = serveur.brouillons.get(depuisKdrive[1]);
        if (cible) cible.pieces = [...cible.pieces, jointe];
        return Response.json(jointe, { status: 201 });
      }
      // Un lien de partage du devis, valable sept jours.
      if (methode === "POST" && /^\/files\/[^/]+\/links$/.test(chemin))
        return Response.json({
          id: "l1",
          chemin: `/p/${"a".repeat(64)}`,
          cree_a: 1_800_000_000,
          expire_a: 1_800_604_800,
        });
      // « Mes fichiers » ne contient qu’un devis, à la racine.
      if (chemin.startsWith("/files"))
        return Response.json({
          dossier: null,
          chemin: [],
          entrees: [
            {
              id: "f1",
              genre: "fichier",
              nom: "devis.txt",
              version: 1,
              type: "text/plain",
              taille: 5,
              modifie: 0,
            },
          ],
          espace: { utilise: 5, quota: 1000 },
        });
      const copie = chemin.match(/^\/drafts\/([^/]+)\/attachments\/copy$/);
      if (copie) {
        const { piece, fichier } = JSON.parse(String(init?.body));
        serveur.demandes.push({ methode, chemin, piece });
        const refus = serveur.refus.shift();
        if (refus) return erreur(refus.statut, refus.corps);
        const jointe: PieceJointe = {
          id: piece,
          nom: fichier === "f1" ? "devis.txt" : fichier,
          type: "text/plain",
          taille: 5,
          recu: 5,
          etat: "complete",
        };
        const cible = serveur.brouillons.get(copie[1]);
        if (cible) cible.pieces = [...cible.pieces, jointe];
        return Response.json(jointe, { status: 201 });
      }
      const [, id, piece] =
        chemin.match(/^\/drafts\/([^/]+)(?:\/attachments(?:\/(.+))?)?$/) || [];
      const connu = serveur.brouillons.get(id);
      if (!chemin.includes("/attachments")) {
        if (methode === "GET")
          return connu
            ? Response.json(connu)
            : erreur(404, { code: "brouillon_introuvable", message: "x" });
        const { version_attendue: version, ...contenu } = JSON.parse(
          String(init?.body),
        );
        serveur.demandes.push({ methode, chemin, version });
        const cree = {
          ...brouillon(connu ? connu.pieces : []),
          ...contenu,
          id,
          version: version + 1,
        };
        serveur.brouillons.set(id, cree);
        return Response.json(cree);
      }
      if (methode === "DELETE") {
        serveur.demandes.push({ methode, chemin, piece });
        const refus = serveur.refus.shift();
        if (refus) return erreur(refus.statut, refus.corps);
        const reste = connu?.pieces.filter((p) => p.id !== piece);
        if (!connu || !reste || reste.length === connu.pieces.length)
          return erreur(404, { code: "piece_introuvable", message: "x" });
        connu.pieces = reste;
        return new Response(null, { status: 204 });
      }
      const entetes = init?.headers as Record<string, string>;
      const morceau = init?.body as Blob;
      const position = Number(entetes["X-Pli-Position"]);
      const taille = Number(entetes["X-Pli-Taille"]);
      serveur.demandes.push({
        methode,
        chemin,
        piece: entetes["X-Pli-Piece"],
        position,
        octets: morceau.size,
      });
      // Comme dans le navigateur, une requête annulée échoue aussitôt.
      if (serveur.retenir)
        await new Promise<void>((passer, annuler) => {
          serveur.portes.push(passer);
          init?.signal?.addEventListener("abort", () =>
            annuler(new DOMException("Transfert annulé.", "AbortError")),
          );
        });
      const refus = serveur.refus.shift();
      if (refus) return erreur(refus.statut, refus.corps);
      if (!connu)
        return erreur(404, { code: "brouillon_introuvable", message: "x" });
      if (taille > serveur.tailleMax)
        return erreur(413, {
          code: "piece_trop_grosse",
          message: "Trop gros.",
          taille_max: serveur.tailleMax,
        });
      const recu = position + morceau.size;
      const recue: PieceJointe = {
        id: entetes["X-Pli-Piece"],
        nom: decodeURIComponent(entetes["X-Pli-Nom"]),
        type: entetes["Content-Type"],
        taille,
        recu,
        etat: recu === taille ? "complete" : "en_cours",
      };
      connu.pieces = [...connu.pieces.filter((p) => p.id !== recue.id), recue];
      return Response.json(recue);
    }),
  );
  const vue = render(() => <App />);
  const choisir = async (...fichiers: File[]) =>
    fireEvent.change(
      await vue.findByLabelText("Choisir les fichiers à joindre"),
      { target: { files: fichiers } },
    );
  const pieces = () => vue.findByRole("list", { name: "Pièces jointes" });
  const lignes = async () =>
    within(await pieces())
      .getAllByRole("listitem")
      .map((ligne) => ligne.textContent);
  const passer = async () => {
    await waitFor(() => expect(serveur.portes).toHaveLength(1));
    serveur.portes.shift()?.();
  };
  const morceaux = () =>
    serveur.demandes
      .filter((d) => d.methode === "POST")
      .map((d) => [d.position, d.octets]);
  const objet = () =>
    vue.getByRole("textbox", { name: "Objet" }) as HTMLInputElement;
  return { vue, serveur, choisir, lignes, passer, morceaux, objet, pieces };
}

it("joint un fichier, montre sa progression, l’annule puis le reprend", async () => {
  const { vue, serveur, choisir, lignes, passer, morceaux, objet, pieces } =
    ouvrir("/ecrire");
  // Sans réglages lisibles, le nouveau message s’ouvre vide.
  await vue.findByRole("textbox", { name: "Objet" });
  expect(vue.queryByRole("list", { name: "Pièces jointes" })).toBe(null);
  fireEvent.input(objet(), { target: { value: "Plan d’été" } });
  serveur.retenir = true;
  const pages = window.history.length;
  const taille = 2 * MORCEAU + 600;
  await choisir(fichier("plan.pdf", taille));
  expect(await lignes()).toEqual(["plan.pdf512,6 ko0 %Annuler"]);
  // Le brouillon est d’abord créé avec ce qui est à l’écran, puis reçoit la pièce.
  await passer();
  await waitFor(async () =>
    expect(await lignes()).toEqual(["plan.pdf512,6 ko49 %Annuler"]),
  );
  const [creation] = serveur.demandes;
  expect([creation.methode, creation.version]).toEqual(["PUT", 0]);
  const id = creation.chemin.slice("/drafts/".length);
  expect(serveur.brouillons.get(id)?.objet).toBe("Plan d’été");
  // L’adresse désigne le brouillon dès sa première pièce jointe.
  expect(window.location.pathname).toBe(`/ecrire/${id}`);
  expect(window.history.length).toBe(pages);
  const barre = within(await pieces()).getByRole("progressbar", {
    name: "Transfert de plan.pdf",
  }) as HTMLProgressElement;
  expect([barre.value, barre.max]).toEqual([MORCEAU, taille]);

  // Annuler arrête le transfert et garde ce qui est arrivé.
  await waitFor(() => expect(serveur.portes).toHaveLength(1));
  fireEvent.click(
    vue.getByRole("button", { name: "Annuler le transfert de plan.pdf" }),
  );
  await waitFor(async () =>
    expect(await lignes()).toEqual([
      "plan.pdf512,6 koTransfert annuléReprendreRetirer",
    ]),
  );
  expect(vue.queryByRole("progressbar")).toBe(null);
  serveur.portes.shift()?.();
  expect(objet().value).toBe("Plan d’été");

  // Reprendre poursuit à partir de ce que le serveur a reçu.
  fireEvent.click(
    vue.getByRole("button", { name: "Reprendre le transfert de plan.pdf" }),
  );
  await passer();
  await passer();
  await waitFor(async () =>
    expect(await lignes()).toEqual(["plan.pdf512,6 koJointeRetirer"]),
  );
  expect(morceaux()).toEqual([
    [0, MORCEAU],
    [MORCEAU, MORCEAU],
    [MORCEAU, MORCEAU],
    [2 * MORCEAU, 600],
  ]);
  expect(serveur.brouillons.get(id)?.pieces).toMatchObject([
    { nom: "plan.pdf", type: "application/pdf", recu: taille },
  ]);
  // Une seule création : la pièce n’a pas réenregistré le brouillon.
  expect(serveur.demandes.filter((d) => d.methode === "PUT")).toHaveLength(1);
});

it("garde le texte et les autres pièces quand un transfert échoue", async () => {
  const { vue, serveur, choisir, lignes, objet } = ouvrir(
    `/ecrire/${A}`,
    brouillon([]),
  );
  await vue.findByRole("textbox", { name: "Objet" });
  fireEvent.input(objet(), { target: { value: "Plan d’hiver" } });
  serveur.refus = [{ statut: 503, corps: { code: "panne", message: "x" } }];
  await choisir(fichier("un.pdf", 10), fichier("deux.pdf", 2048));
  await waitFor(async () =>
    expect(await lignes()).toEqual([
      "un.pdf10 oLe transfert a échouéReprendreRetirer",
      "deux.pdf2 koJointeRetirer",
    ]),
  );
  expect(objet().value).toBe("Plan d’hiver");
  expect(vue.queryByText("Modifications non enregistrées")).toBeNull();
  // Un brouillon déjà enregistré n’est pas réenregistré pour recevoir une pièce.
  expect(serveur.demandes.filter((d) => d.methode === "PUT")).toEqual([]);

  fireEvent.click(
    vue.getByRole("button", { name: "Reprendre le transfert de un.pdf" }),
  );
  await waitFor(async () =>
    expect((await lignes())[0]).toBe("un.pdf10 oJointeRetirer"),
  );
  // Retirer une pièce ne touche pas l’autre. Un retrait qui échoue se voit.
  serveur.refus = [{ statut: 503, corps: { code: "panne", message: "x" } }];
  fireEvent.click(vue.getByRole("button", { name: "Retirer deux.pdf" }));
  await waitFor(async () =>
    expect((await lignes())[1]).toBe("deux.pdf2 koLe retrait a échouéRetirer"),
  );
  fireEvent.click(vue.getByRole("button", { name: "Retirer deux.pdf" }));
  await waitFor(async () =>
    expect(await lignes()).toEqual(["un.pdf10 oJointeRetirer"]),
  );
  expect(serveur.brouillons.get(A)?.pieces.map((p) => p.nom)).toEqual([
    "un.pdf",
  ]);
});

it("refuse un fichier trop gros en donnant la taille autorisée, sans perdre le brouillon", async () => {
  const { vue, serveur, choisir, lignes, objet } = ouvrir(
    `/ecrire/${A}`,
    brouillon([]),
  );
  await vue.findByRole("textbox", { name: "Objet" });
  serveur.tailleMax = 1024 * 1024;
  await choisir(fichier("gros.zip", 1024 * 1024 + 1));
  await waitFor(async () =>
    expect(await lignes()).toEqual([
      "gros.zip1 MoRefusé : la taille autorisée est de 1 MoRetirer",
    ]),
  );
  // Une réponse sans détail annonce le refus sans taille.
  serveur.refus = [{ statut: 413, corps: null }];
  await choisir(fichier("lourd.zip", 10));
  await waitFor(async () =>
    expect((await lignes())[1]).toBe(
      "lourd.zip10 oRefusé : ce fichier dépasse la taille autoriséeRetirer",
    ),
  );
  expect(objet().value).toBe("Plan d’été");
  expect(vue.queryByText("Enregistré dans Brouillons")).toBeNull();
  expect(serveur.brouillons.get(A)?.pieces).toEqual([]);
  // Le serveur ne connaît pas ces pièces : les retirer les fait simplement disparaître.
  fireEvent.click(vue.getByRole("button", { name: "Retirer gros.zip" }));
  fireEvent.click(vue.getByRole("button", { name: "Retirer lourd.zip" }));
  await waitFor(() =>
    expect(vue.queryByRole("list", { name: "Pièces jointes" })).toBe(null),
  );
});

it("joint les fichiers déposés sur la rédaction, et eux seuls", async () => {
  const { vue, serveur, lignes } = ouvrir(`/ecrire/${A}`, brouillon([]));
  await vue.findByRole("textbox", { name: "Objet" });
  const zone = vue.getByRole("textbox", { name: "Objet" });
  const depot = (files: File[], types: string[]) => ({
    dataTransfer: { files, types },
  });
  const indice = () =>
    vue.queryByText("Déposez vos fichiers ici pour les joindre.");
  // Un texte glissé garde son comportement habituel.
  expect(fireEvent.dragOver(zone, depot([], ["text/plain"]))).toBe(true);
  expect(fireEvent.dragOver(zone)).toBe(true);
  expect(indice()).toBe(null);
  expect(fireEvent.drop(zone, depot([], ["text/plain"]))).toBe(true);
  expect(serveur.demandes).toEqual([]);

  expect(fireEvent.dragOver(zone, depot([], ["Files"]))).toBe(false);
  await waitFor(() => expect(indice()).not.toBe(null));
  fireEvent.dragLeave(zone);
  await waitFor(() => expect(indice()).toBe(null));
  fireEvent.dragOver(zone, depot([], ["Files"]));
  await waitFor(() => expect(indice()).not.toBe(null));
  expect(
    fireEvent.drop(
      zone,
      depot([fichier("depose.txt", 5, "text/plain")], ["Files"]),
    ),
  ).toBe(false);
  await waitFor(async () =>
    expect(await lignes()).toEqual(["depose.txt5 oJointeRetirer"]),
  );
  expect(indice()).toBe(null);
  expect(serveur.brouillons.get(A)?.pieces).toMatchObject([
    { nom: "depose.txt", type: "text/plain", recu: 5 },
  ]);
});

it("annonce 0 % pour un fichier vide en attente du serveur", async () => {
  const { vue, serveur, choisir, lignes, passer } = ouvrir(
    `/ecrire/${A}`,
    brouillon([]),
  );
  await vue.findByRole("textbox", { name: "Objet" });
  serveur.retenir = true;
  await choisir(fichier("vide.txt", 0, "text/plain"));
  expect(await lignes()).toEqual(["vide.txt0 o0 %Annuler"]);
  await passer();
  await waitFor(async () =>
    expect(await lignes()).toEqual(["vide.txt0 oJointeRetirer"]),
  );
});

it("signale après rechargement la pièce à joindre à nouveau, puis la reprend", async () => {
  const jointe: PieceJointe = {
    id: "0190a1b2-0000-7000-8000-0000000000c1",
    nom: "jointe.pdf",
    type: "application/pdf",
    taille: 500,
    recu: 500,
    etat: "complete",
  };
  const coupee: PieceJointe = {
    ...jointe,
    id: "0190a1b2-0000-7000-8000-0000000000c2",
    nom: "coupée.pdf",
    recu: 200,
    etat: "en_cours",
  };
  const { vue, serveur, choisir, lignes, morceaux } = ouvrir(
    `/ecrire/${A}`,
    brouillon([jointe, coupee]),
  );
  expect(await lignes()).toEqual([
    "jointe.pdf500 oJointeRetirer",
    "coupée.pdf500 oÀ joindre à nouveauRetirer",
  ]);
  expect(vue.queryByRole("button", { name: /Reprendre/ })).toBe(null);
  // Le même fichier, choisi à nouveau, reprend la pièce du début, sous son identifiant.
  await choisir(fichier("coupée.pdf", 500));
  await waitFor(async () =>
    expect(await lignes()).toEqual([
      "jointe.pdf500 oJointeRetirer",
      "coupée.pdf500 oJointeRetirer",
    ]),
  );
  expect(morceaux()).toEqual([[0, 500]]);
  expect(serveur.demandes[0].piece).toBe(coupee.id);
  expect(serveur.brouillons.get(A)?.pieces).toHaveLength(2);
});

it("refuse une pièce faute de place en disant l’espace nécessaire, sans perdre le brouillon", async () => {
  const { vue, serveur, choisir, lignes, objet } = ouvrir(
    `/ecrire/${A}`,
    brouillon([]),
  );
  await vue.findByRole("textbox", { name: "Objet" });
  serveur.refus = [
    {
      statut: 507,
      corps: {
        code: "quota_depasse",
        message: "Plein.",
        necessaire: 10,
        libre: 4,
      },
    },
  ];
  await choisir(fichier("plan.pdf", 10));
  await waitFor(async () =>
    expect(await lignes()).toEqual([
      "plan.pdf10 oEspace insuffisant. Nécessaire : 10 o · libre : 4 oReprendreRetirer",
    ]),
  );
  expect(objet().value).toBe("Plan d’été");
  // L’espace libéré, la pièce repart et rejoint le brouillon.
  fireEvent.click(
    vue.getByRole("button", { name: "Reprendre le transfert de plan.pdf" }),
  );
  await waitFor(async () =>
    expect(await lignes()).toEqual(["plan.pdf10 oJointeRetirer"]),
  );
});

it("joint une copie figée choisie dans Mes fichiers", async () => {
  const { vue, serveur, lignes } = ouvrir(`/ecrire/${A}`, brouillon([]));
  await vue.findByRole("textbox", { name: "Objet" });
  fireEvent.click(vue.getByRole("button", { name: "Plus d’options" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Joindre depuis Mes fichiers" }),
  );
  const boite = await vue.findByRole("dialog", {
    name: "Joindre depuis Mes fichiers",
  });
  fireEvent.click(
    await within(boite).findByRole("button", { name: "devis.txt" }),
  );
  await waitFor(async () =>
    expect(await lignes()).toEqual(["devis.txt5 oJointeRetirer"]),
  );
  expect(vue.queryByRole("dialog")).toBe(null);
  const [demande] = serveur.demandes.filter((d) => d.chemin.endsWith("/copy"));
  expect(demande.chemin).toBe(`/drafts/${A}/attachments/copy`);
  expect(demande.piece).toMatch(/^[0-9a-f-]{36}$/);
  expect(serveur.brouillons.get(A)?.pieces.map((p) => p.nom)).toEqual([
    "devis.txt",
  ]);
});

it("referme le choix de Mes fichiers sans rien joindre", async () => {
  const { vue, serveur } = ouvrir(`/ecrire/${A}`, brouillon([]));
  await vue.findByRole("textbox", { name: "Objet" });
  fireEvent.click(vue.getByRole("button", { name: "Plus d’options" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Joindre depuis Mes fichiers" }),
  );
  const boite = await vue.findByRole("dialog", {
    name: "Joindre depuis Mes fichiers",
  });
  fireEvent.click(within(boite).getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(vue.queryByRole("dialog")).toBe(null));
  expect(serveur.demandes.filter((d) => d.chemin.endsWith("/copy"))).toEqual(
    [],
  );
});

const lie = {
  active: true,
  liaison: {
    drive: 777,
    nom: "kDrive de la recette",
    lie_a: 1_800_000_000,
    etat: "pret",
  },
};

it("joint une copie figée choisie dans le kDrive lié", async () => {
  const { vue, serveur, lignes } = ouvrir(`/ecrire/${A}`, brouillon([]), lie);
  fireEvent.click(await vue.findByRole("button", { name: "Plus d’options" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Joindre depuis kDrive" }),
  );
  const boite = await vue.findByRole("dialog", {
    name: "Joindre depuis kDrive",
  });
  fireEvent.click(
    await within(boite).findByRole("button", { name: "notes.txt" }),
  );
  await waitFor(async () =>
    expect(await lignes()).toEqual(["notes.txt16 oJointeRetirer"]),
  );
  expect(vue.queryByRole("dialog")).toBe(null);
  const [demande] = serveur.demandes.filter((d) =>
    d.chemin.endsWith("/kdrive"),
  );
  expect(demande.chemin).toBe(`/drafts/${A}/attachments/kdrive`);
  expect(demande.piece).toMatch(/^[0-9a-f-]{36}$/);
  // Le fichier choisi est désigné par son identifiant dans kDrive.
  expect(demande.octets).toBe(4);
});

it("ferme le choix de kDrive sans rien joindre", async () => {
  const { vue, serveur } = ouvrir(`/ecrire/${A}`, brouillon([]), lie);
  fireEvent.click(await vue.findByRole("button", { name: "Plus d’options" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Joindre depuis kDrive" }),
  );
  const boite = await vue.findByRole("dialog", {
    name: "Joindre depuis kDrive",
  });
  fireEvent.click(within(boite).getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(vue.queryByRole("dialog")).toBe(null));
  expect(serveur.demandes.filter((d) => d.chemin.endsWith("/kdrive"))).toEqual(
    [],
  );
});

it("insère dans le corps le lien de partage d’un fichier de Mes fichiers", async () => {
  const { vue } = ouvrir(`/ecrire/${A}`, brouillon([]));
  const corps = await vue.findByRole("textbox", { name: "Contenu du message" });
  fireEvent.click(vue.getByRole("button", { name: "Plus d’options" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Insérer un lien de partage" }),
  );
  const choix = await vue.findByRole("dialog", {
    name: "Insérer un lien de partage",
  });
  fireEvent.click(
    await within(choix).findByRole("button", { name: "devis.txt" }),
  );
  fireEvent.click(await vue.findByRole("button", { name: "Insérer le lien" }));
  await vue.findByText(/^Lien de partage inséré/);
  expect(corps.textContent).toContain(`/p/${"a".repeat(64)}`);
});

it("ne propose kDrive que s’il est permis et lié", async () => {
  for (const kdrive of [
    undefined,
    { active: false, liaison: null },
    { active: true, liaison: null },
    { active: false, liaison: lie.liaison },
  ]) {
    const { vue } = ouvrir(`/ecrire/${A}`, brouillon([]), kdrive);
    fireEvent.click(await vue.findByRole("button", { name: "Plus d’options" }));
    await vue.findByRole("button", { name: "Joindre depuis Mes fichiers" });
    await new Promise((suite) => setTimeout(suite, 20));
    expect(
      vue.queryByRole("button", { name: "Joindre depuis kDrive" }),
      JSON.stringify(kdrive),
    ).toBeNull();
    vue.unmount();
  }
});
