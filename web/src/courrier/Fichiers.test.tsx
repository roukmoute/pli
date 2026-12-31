import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import receptionVide from "../../tests/reception-vide.json";
import { croiser, oublierVeilles, Veille } from "../../tests/veille";
import App from "../App";
import type { PieceGalerie } from "../sync/fichiers";
import type { EntreeFichier } from "../sync/mes-fichiers";

afterEach(oublierVeilles);
ouvrirLesDialogues();

// Midi le 1er janvier 2025 à l’heure locale : la date affichée ne dépend pas du fuseau.
const MIDI = new Date(2025, 0, 1, 12).getTime() / 1000;

function piece(
  nom: string,
  type: PieceGalerie["type"],
  mime: string,
  expediteur: PieceGalerie["expediteur"],
  partie = "2",
): PieceGalerie {
  return {
    message: "1-1-5",
    fil: "1/id/lettre",
    partie,
    nom,
    mime,
    type,
    taille: 1234,
    date: MIDI,
    expediteur,
  };
}
const CAISSE = { nom: "Caisse", adresse: "caisse@recette.test" };
const NOA = { nom: null, adresse: "noa@recette.test" };
const RECU = piece("recu.pdf", "pdf", "application/pdf", CAISSE);
const TIMBRE = piece("timbre.png", "image", "image/png", CAISSE, "3");
const PLAN = piece(
  "Plan.ods",
  "tableur",
  "application/vnd.oasis.opendocument.spreadsheet",
  NOA,
);

type Galerie = (url: URL) => Response | Promise<Response>;

// Page de galerie qui répond à la demande de l’adresse.
function page(url: URL, pieces: PieceGalerie[], suite: string | null = null) {
  return Response.json({
    type: url.searchParams.get("type"),
    expediteur: url.searchParams.get("expediteur"),
    tri: url.searchParams.get("tri") ?? "date",
    pieces,
    expediteurs: [
      { adresse: CAISSE.adresse, nom: CAISSE.nom, pieces: 2 },
      { adresse: NOA.adresse, nom: null, pieces: 1 },
    ],
    curseur_suivant: suite,
  });
}

function ouvrir(route: string, galerie: Galerie) {
  history.replaceState(null, "", route);
  const demandes: URL[] = [];
  const lectures: string[] = [];
  const copies: EntreeFichier[] = [];
  vi.stubGlobal("IntersectionObserver", Veille);
  vi.stubGlobal("fetch", async (adresse: string, init?: RequestInit) => {
    const url = new URL(adresse, "http://pli.test");
    if (url.pathname === "/api/v1/session")
      return Response.json({
        account_id: 3,
        address: "noa@recette.test",
        expires_at: Math.floor(Date.now() / 1000) + 600,
      });
    if (url.pathname === "/api/v1/files/attachments") {
      demandes.push(url);
      return galerie(url);
    }
    if (url.pathname === "/api/v1/views/reception")
      return Response.json(receptionVide);
    // Une copie conservée rejoint la racine de « Mes fichiers » sous son nom.
    if (url.pathname === "/api/v1/files" && init?.method === "POST") {
      const copie: EntreeFichier = {
        id: "e1",
        genre: "fichier",
        nom: decodeURIComponent(
          new Headers(init.headers).get("X-Pli-Nom") ?? "",
        ),
        version: 1,
        taille: 3,
        modifie: 0,
      };
      copies.push(copie);
      return Response.json(copie, { status: 201 });
    }
    if (url.pathname === "/api/v1/files")
      return Response.json({
        dossier: null,
        chemin: [],
        entrees: copies,
        espace: { utilise: 0, quota: 1024 * 1024 },
      });
    if (url.pathname.startsWith("/api/v1/messages/")) {
      lectures.push(url.pathname);
      if (url.pathname === "/api/v1/messages/1-1-5")
        return Response.json({
          etat: "disponible",
          contenu: {
            html: "",
            pieces: [
              { partie: "2", servi: "application/pdf", nom: "recu.pdf" },
              { partie: "3", servi: "image/png", nom: "timbre.png" },
            ],
          },
        });
      if (url.pathname.startsWith("/api/v1/messages/1-1-5/parts/"))
        return new Response(new Uint8Array([1, 2, 3]));
    }
    return Response.json(
      { code: "absent", message: "Absent." },
      { status: 404 },
    );
  });
  const vue = render(() => <App />);
  const liste = () => vue.getByRole("list", { name: "Pièces du courrier" });
  const cartes = () =>
    within(liste())
      .getAllByRole("listitem")
      .map((carte) => carte.querySelector("strong")?.textContent);
  const choisir = (libelle: string, valeur: string) => {
    const liste = vue.getByLabelText(libelle) as HTMLSelectElement;
    liste.value = valeur;
    fireEvent.change(liste);
  };
  return { vue, demandes, lectures, liste, cartes, choisir };
}

it("liste les pièces avec leur lettre source et combine les filtres par type et par expéditeur", async () => {
  const { vue, demandes, cartes, choisir } = ouvrir("/fichiers", (url) => {
    const type = url.searchParams.get("type");
    const expediteur = url.searchParams.get("expediteur");
    const toutes = [RECU, TIMBRE, PLAN].filter(
      (p) =>
        (!type || p.type === type) &&
        (!expediteur || p.expediteur.adresse === expediteur),
    );
    return page(url, toutes);
  });
  await vue.findByRole("heading", { name: "Fichiers", level: 1 });
  expect(vue.getByText("noa@recette.test", { selector: "bdi" })).toBeTruthy();
  await waitFor(() =>
    expect(cartes()).toEqual(["recu.pdf", "timbre.png", "Plan.ods"]),
  );
  const onglets = vue.getByRole("navigation", {
    name: "Sections des fichiers",
  });
  expect(
    within(onglets)
      .getAllByRole("link")
      .map((lien) => [lien.textContent, lien.getAttribute("aria-current")]),
  ).toEqual([
    ["Tous les fichiers", "page"],
    ["Mes fichiers", null],
    ["Pièces du courrier", null],
  ]);
  const recu = vue.getByText("recu.pdf").closest("li") as HTMLElement;
  expect(recu.textContent).toContain("PDF · 1,2 ko · 1 janv. 2025");
  expect(recu.textContent).toContain("Caisse");
  expect(vue.getByText("Plan.ods").closest("li")?.textContent).toContain(
    "noa@recette.test",
  );
  const source = within(recu).getByRole("link", {
    name: "Ouvrir le message source recu.pdf",
  });
  expect(source.getAttribute("href")).toBe(
    "/fil/1%2Fid%2Flettre/message/1-1-5",
  );
  expect(JSON.parse(source.getAttribute("state") ?? "{}")).toEqual({
    retour: "/fichiers",
  });
  // Les filtres vivent dans l’adresse et se combinent, sans nouvelle entrée d’historique
  // ni retour en haut de la page.
  const longueur = history.length;
  const defilement = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  choisir("Type de fichier", "pdf");
  await waitFor(() => expect(cartes()).toEqual(["recu.pdf"]));
  expect(location.search).toBe("?type=pdf");
  const type = vue.getByLabelText("Type de fichier") as HTMLSelectElement;
  expect(type.value).toBe("pdf");
  choisir("Type de fichier", "video");
  await vue.findByText("Aucun résultat");
  choisir("Type de fichier", "pdf");
  await waitFor(() => expect(cartes()).toEqual(["recu.pdf"]));
  choisir("Expéditeur", "noa@recette.test");
  await vue.findByText("Aucun résultat");
  expect(location.search).toBe("?type=pdf&expediteur=noa%40recette.test");
  // Choisi parmi ceux proposés, l’expéditeur n’est pas proposé deux fois.
  expect(
    (vue.getByLabelText("Expéditeur") as HTMLSelectElement).options.length,
  ).toBe(3);
  choisir("Type de fichier", "tableur");
  await waitFor(() => expect(cartes()).toEqual(["Plan.ods"]));
  choisir("Trier par", "nom");
  await waitFor(() => expect(location.search).toContain("tri=nom"));
  choisir("Expéditeur", "");
  choisir("Type de fichier", "");
  await waitFor(() => expect(location.search).toBe("?tri=nom"));
  expect(demandes.at(-1)?.search).toBe("?tri=nom");
  expect(history.length).toBe(longueur);
  expect(defilement).not.toHaveBeenCalled();
  expect(type.value).toBe("");
  // Les expéditeurs proposés reviennent avec la page.
  await waitFor(() =>
    expect(
      (vue.getByLabelText("Expéditeur") as HTMLSelectElement).options.length,
    ).toBe(3),
  );
});

it("annonce une galerie vide et un Mes fichiers vide, puis réessaie après une panne", async () => {
  let essais = 0;
  let livrer!: () => void;
  const attente = new Promise<void>((fin) => {
    livrer = fin;
  });
  const { vue, demandes } = ouvrir("/fichiers", async (url) => {
    essais += 1;
    if (essais === 1) await attente;
    if (essais === 2)
      return Response.json({ code: "x", message: "Panne." }, { status: 503 });
    return page(url, []);
  });
  // Pendant le chargement, la galerie ne se dit pas vide.
  await vue.findByText("Chargement des pièces…");
  expect(vue.queryByText("Aucune pièce dans le courrier.")).toBeNull();
  livrer();
  await vue.findByText("Aucune pièce dans le courrier.");
  expect(vue.queryByText("Chargement des pièces…")).toBeNull();
  expect(vue.queryByText("Les pièces n’ont pas pu être chargées.")).toBeNull();
  fireEvent.click(vue.getByRole("link", { name: "Mes fichiers" }));
  await vue.findByText("Ce dossier est vide.");
  expect(vue.queryByLabelText("Type de fichier")).toBeNull();
  fireEvent.click(vue.getByRole("link", { name: "Pièces du courrier" }));
  await vue.findByText("Les pièces n’ont pas pu être chargées.");
  fireEvent.click(vue.getByRole("button", { name: "Réessayer" }));
  await vue.findByText("Aucune pièce dans le courrier.");
  expect(vue.queryByRole("alert")).toBeNull();
  expect(demandes).toHaveLength(3);
});

it("charge les pièces suivantes au bouton puis à l’approche du bas de la liste", async () => {
  const { vue, demandes, cartes } = ouvrir("/fichiers?tri=taille", (url) => {
    const curseur = url.searchParams.get("curseur");
    if (!curseur) return page(url, [RECU], "c1");
    if (curseur === "c1") return page(url, [TIMBRE], "c2");
    return page(url, [PLAN]);
  });
  await waitFor(() => expect(cartes()).toEqual(["recu.pdf"]));
  fireEvent.click(
    await vue.findByRole("button", { name: "Afficher les pièces suivantes" }),
  );
  await waitFor(() => expect(cartes()).toEqual(["recu.pdf", "timbre.png"]));
  expect(demandes.at(-1)?.searchParams.get("curseur")).toBe("c1");
  expect(demandes.at(-1)?.searchParams.get("tri")).toBe("taille");
  await vue.findByRole("button", { name: "Afficher les pièces suivantes" });
  croiser(document.body, true);
  await waitFor(() =>
    expect(cartes()).toEqual(["recu.pdf", "timbre.png", "Plan.ods"]),
  );
  expect(demandes.at(-1)?.searchParams.get("curseur")).toBe("c2");
  expect(
    vue.queryByRole("button", { name: "Afficher les pièces suivantes" }),
  ).toBeNull();
  // Sans page suivante, l’approche du bas ne demande plus rien.
  croiser(document.body, true);
  expect(demandes).toHaveLength(3);
});

it("ouvre l’aperçu ou télécharge une pièce après l’ouverture de sa lettre, et charge les miniatures à l’approche", async () => {
  const urls = vi.fn((_fichier: Blob) => "blob:piece");
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: urls, revokeObjectURL: vi.fn() }),
  );
  const clic = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  const { vue, lectures } = ouvrir("/fichiers", (url) =>
    page(url, [RECU, TIMBRE, { ...PLAN, message: "9-1-9" }]),
  );
  const timbre = (await vue.findByText("timbre.png")).closest(
    "li",
  ) as HTMLElement;
  // Aucune pièce n’est lue avant un geste, ou avant qu’une miniature approche.
  expect(lectures).toEqual([]);
  croiser(timbre, true);
  await waitFor(() =>
    expect(timbre.querySelector("img")?.getAttribute("src")).toBe("blob:piece"),
  );
  expect(lectures).toEqual([
    "/api/v1/messages/1-1-5",
    "/api/v1/messages/1-1-5/parts/3",
  ]);
  // Un PDF ne prend pas de miniature.
  const recu = vue.getByText("recu.pdf").closest("li") as HTMLElement;
  croiser(recu, true);
  expect(lectures).toHaveLength(2);
  fireEvent.click(
    within(recu).getByRole("button", { name: "Aperçu recu.pdf" }),
  );
  await vue.findByTitle("Aperçu de recu.pdf");
  expect(lectures.slice(2)).toEqual([
    "/api/v1/messages/1-1-5",
    "/api/v1/messages/1-1-5/parts/2",
  ]);
  fireEvent.click(
    within(timbre).getByRole("button", { name: "Télécharger timbre.png" }),
  );
  await waitFor(() => expect(clic).toHaveBeenCalledTimes(1));
  expect((clic.mock.contexts[0] as HTMLAnchorElement).download).toBe(
    "timbre.png",
  );
  // La lettre d’une pièce absente ne la sert pas : la carte le dit.
  const plan = vue.getByText("Plan.ods").closest("li") as HTMLElement;
  expect(within(plan).queryByRole("alert")).toBeNull();
  expect(
    within(plan).queryByRole("button", { name: "Aperçu Plan.ods" }),
  ).toBeNull();
  fireEvent.click(
    within(plan).getByRole("button", { name: "Télécharger Plan.ods" }),
  );
  await within(plan).findByText("La messagerie n’a pas rendu cette pièce.");
  expect(within(recu).queryByRole("alert")).toBeNull();
});

it("garde proposé l’expéditeur choisi, même absent des pièces de cette famille", async () => {
  const { vue } = ouvrir("/fichiers?expediteur=inconnu%40recette.test", (url) =>
    page(url, []),
  );
  await vue.findByText("Aucun résultat");
  const liste = vue.getByLabelText("Expéditeur") as HTMLSelectElement;
  expect([...liste.options].map((option) => option.value)).toEqual([
    "",
    "caisse@recette.test",
    "noa@recette.test",
    "inconnu@recette.test",
  ]);
  expect(liste.value).toBe("inconnu@recette.test");
});

it("conserve dans Mes fichiers une copie de la pièce choisie", async () => {
  const { vue } = ouvrir("/fichiers", (url) => page(url, [RECU, TIMBRE]));
  const copies = within(
    await vue.findByRole("region", { name: "Mes fichiers" }),
  );
  await copies.findByText(/Vos imports/);
  const timbre = (await vue.findByText("timbre.png")).closest(
    "li",
  ) as HTMLElement;
  fireEvent.click(
    within(timbre).getByRole("button", {
      name: "Conserver une copie dans Mes fichiers : timbre.png",
    }),
  );
  expect((await within(timbre).findByRole("status")).textContent).toBe(
    "Copie conservée dans Mes fichiers : timbre.png",
  );
  const lien = within(timbre).getByRole("link", { name: /Copie conservée/ });
  expect(lien.getAttribute("href")).toBe("/fichiers/mes-fichiers");
  await copies.findByRole("button", { name: "Télécharger timbre.png" });
  expect(
    copies.queryByRole("button", { name: "Supprimer timbre.png" }),
  ).toBeNull();
  fireEvent.click(lien);
  await vue.findByRole("button", { name: "Importer des fichiers" });
  await vue.findByRole("button", { name: "Renommer timbre.png" });
});

it.each(["", "?source=courrier"])(
  "garde uniquement Mes fichiers actif à son adresse%s",
  async (suite) => {
    const { vue, demandes } = ouvrir(`/fichiers/mes-fichiers${suite}`, (url) =>
      page(url, [RECU]),
    );
    await vue.findByRole("button", { name: "Importer des fichiers" });
    const onglets = within(
      vue.getByRole("navigation", { name: "Sections des fichiers" }),
    );
    expect(onglets.getByRole("link", { current: "page" }).textContent).toBe(
      "Mes fichiers",
    );
    expect(demandes).toHaveLength(0);
  },
);

it("isole les pièces jointes et conserve cet onglet en changeant le filtre", async () => {
  const { vue, choisir, demandes } = ouvrir(
    "/fichiers?source=courrier",
    (url) => page(url, [RECU]),
  );
  await vue.findByText("recu.pdf");
  const onglets = within(
    vue.getByRole("navigation", { name: "Sections des fichiers" }),
  );
  const actif = () =>
    onglets.getByRole("link", { current: "page" }).textContent;
  expect(actif()).toBe("Pièces du courrier");
  expect(vue.queryByRole("region", { name: "Mes fichiers" })).toBeNull();
  choisir("Type de fichier", "pdf");
  await waitFor(() => expect(demandes).toHaveLength(2));
  expect(location.search).toBe("?type=pdf&source=courrier");
  expect(actif()).toBe("Pièces du courrier");
  expect(demandes.at(-1)?.search).toBe("?type=pdf");
  choisir("Type de fichier", "");
  await waitFor(() => expect(location.search).toBe("?source=courrier"));
  fireEvent.click(vue.getByRole("link", { name: "Tous les fichiers" }));
  await vue.findByRole("region", { name: "Mes fichiers" });
  expect(actif()).toBe("Tous les fichiers");
  expect(location.search).toBe("");
  expect(vue.getByRole("heading", { name: "Pièces du courrier" })).toBeTruthy();
});
