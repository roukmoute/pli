import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { fil, page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { croiser, oublierVeilles, Veille } from "../../tests/veille";
import App from "../App";
import type { Fil } from "../sync";
import * as onglet from "../sync/onglet";
import { choisirReception, confirmerBoite } from "../sync/onglet";

const alice = "alice@recette.test",
  bob = "bob@recette.test";
afterEach(() => {
  confirmerBoite();
  choisirReception("toutes");
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Appel {
  url: string;
  compte: string | null;
  corps?: Record<string, unknown>;
}

/** Lettre de la boîte `compte`, désignée par son dernier message. */
function lettre(compte: number, id: string, date: number, nonLu = true) {
  return {
    ...fil(id, date, nonLu),
    compte,
    expediteur: { nom: null, adresse: `info${compte}@recette.test` },
    message: `${compte}-1-${date}`,
  };
}
type Lettre = ReturnType<typeof lettre>;

const boites = [alice, bob].map((adresse, i) => ({
  id: i + 1,
  adresse,
  total: 2,
  revision: 2,
  en_attente: 0,
  etiquette: { nom: adresse.split("@")[0], couleur: i },
}));

/**
 * L’application de Bob (boîte 2), à qui Alice (boîte 1) est rattachée. Chaque liste
 * réunie rend `listes[vue]` ; la boîte seule de Bob rend ses propres lettres.
 */
function monter(
  route: string,
  listes: Record<string, Lettre[]>,
  options: {
    filtre?: boolean;
    visites?: Record<string, number | null>;
    /** Expéditeurs en attente dans la boîte d’Alice. */
    enAttente?: number;
    /** Réponse des listes réunies, à la place de leur page. */
    reunies?: () => Promise<Response>;
  } = {},
) {
  oublierVeilles();
  confirmerBoite();
  if (options.filtre) choisirReception("filtre");
  history.replaceState(null, "", route);
  const appels: Appel[] = [];
  const retires: Record<number, string[]> = {};
  vi.stubGlobal("IntersectionObserver", Veille);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const compte = new Headers(init.headers).get("X-Pli-Compte");
      const corps = init.body ? JSON.parse(String(init.body)) : undefined;
      appels.push({ url, compte, corps });
      if (url === "/api/v1/session")
        return Response.json({
          account_id: 2,
          address: bob,
          expires_at: Math.floor(Date.now() / 1000) + 300,
          plusieurs_boites: true,
        });
      const reunie = url.match(/^\/api\/v1\/views\/(\w+)\?unifiee=1$/);
      if (reunie) {
        if (options.reunies) return options.reunies();
        const fils = listes[reunie[1]] ?? [];
        return Response.json({
          boites: boites.map((b) =>
            b.id === 1 ? { ...b, en_attente: options.enAttente ?? 0 } : b,
          ),
          nouveaux: fils.filter((f) => f.non_lu),
          deja_vus: fils.filter((f) => !f.non_lu),
          total: fils.length,
          curseur_suivant: null,
        });
      }
      if (/^\/api\/v1\/views\/\w+\/changements$/.test(url))
        return Response.json({
          boites,
          remplaces: [],
          modifies: [],
          retires,
          suivants: [],
        });
      const seule = url.match(/^\/api\/v1\/views\/(\w+)$/);
      if (seule) {
        const fils: Fil[] = (listes[seule[1]] ?? []).filter(
          (f) => f.compte === 2,
        );
        return Response.json({ ...page(fils), vue: seule[1], compte: 2 });
      }
      if (url === "/api/v1/feed/visit")
        return Response.json({
          precedente: options.visites?.[compte ?? ""] ?? null,
          presentee: true,
        });
      if (url === "/api/v1/operations") {
        const cibles = corps.cibles as string[];
        if (["corbeille", "changer_destination"].includes(corps.type))
          retires[Number(compte)] = [
            ...(retires[Number(compte)] ?? []),
            ...cibles,
          ];
        return Response.json({
          etat: "confirmee",
          revision: 8,
          resultats: cibles.map((id) => ({ id, etat: "confirme" })),
        });
      }
      // Le transfert préparé n’est pas l’objet de ces tests : la messagerie le refuse.
      if (url.endsWith("/forward")) return new Response(null, { status: 404 });
      const image = url.match(/^\/api\/v1\/messages\/([^/]+)\/images\/\d+$/);
      if (image) return new Response(new Blob(["png"], { type: "image/png" }));
      const message = url.match(/^\/api\/v1\/messages\/([^/]+)$/);
      if (message)
        return Response.json({
          etat: "disponible",
          version: 1,
          contenu: {
            html: `<p>Texte de ${message[1]}</p><img src="cid:pli-0">`,
            images: [{ type: "integree", partie: 2 }],
            pieces: [],
          },
        });
      if (url.startsWith("/api/v1/threads/")) return Response.json([]);
      if (url === "/api/v1/folders") return Response.json({ folders: [] });
      if (url === "/api/v1/accounts")
        return Response.json({
          boites: boites.map(({ id, adresse }) => ({ id, adresse })),
          gestion: false,
        });
      return Response.json({});
    }),
  );
  const vue = render(() => <App />);
  const carte = (id: string) =>
    vue.getByRole("article", { name: `Lettre ${id}` });
  const etiquettes = () =>
    Array.from(vue.container.querySelectorAll("[data-fil] small"), (s) =>
      s.getAttribute("title"),
    );
  const portee = (texte: string) =>
    vue.getByRole("button", { name: `Boîtes · ${texte}` });
  return { vue, appels, carte, etiquettes, portee };
}

// Les gestes d’une carte du Flux s’ouvrent dans son menu.
async function gestes(carte: HTMLElement) {
  fireEvent.click(
    within(carte).getByRole("button", { name: "Gestes de la lettre" }),
  );
  return within(
    await within(carte).findByRole("group", { name: "Gestes de la lettre" }),
  );
}

it("réunit le Flux de toutes les boîtes, chaque lettre lue dans sa boîte avec son étiquette", async () => {
  const { vue, appels, carte, etiquettes, portee } = monter("/flux", {
    flux: [lettre(1, "A", 40), lettre(2, "B", 30, false)],
  });
  await vue.findByRole("article", { name: "Lettre A" });
  vue.getByRole("article", { name: "Lettre B" });
  expect(portee("Toutes les boîtes")).toBeDefined();
  expect(etiquettes()).toEqual([alice, bob]);
  // Comme sur une ligne réunie, la carte nomme sa boîte à qui ne voit pas l’étiquette.
  within(carte("A")).getByRole("button", {
    name: /Lettre A.*Boîte alice@recette\.test/,
  });
  croiser(carte("A"), true);
  croiser(carte("B"), true);
  const cadre = await within(carte("A")).findByTitle("Contenu du message");
  expect(cadre.getAttribute("srcdoc")).toContain("Texte de 1-1-40");
  await within(carte("B")).findByTitle("Contenu du message");
  // Chaque lettre, et ses images intégrées, se lisent dans sa propre boîte.
  await waitFor(() =>
    expect(
      appels
        .filter((a) => a.url.startsWith("/api/v1/messages/"))
        .map((a) => [a.url, a.compte])
        .sort(),
    ).toEqual([
      ["/api/v1/messages/1-1-40", "1"],
      ["/api/v1/messages/1-1-40/images/2", "1"],
      ["/api/v1/messages/2-1-30", "2"],
      ["/api/v1/messages/2-1-30/images/2", "2"],
    ]),
  );
  // La visite du Flux de chaque boîte se retient dans cette boîte.
  expect(
    appels
      .filter((a) => a.url === "/api/v1/feed/visit")
      .map((a) => a.compte)
      .sort(),
  ).toEqual(["1", "2"]);
  // À la première visite de chaque boîte, aucune lettre n’est dite nouvelle.
  expect(vue.queryByText("Nouveau depuis votre dernière visite")).toBeNull();
});

it("agit sur une lettre dans sa boîte, et ne transfère que celles de la boîte de l’onglet", async () => {
  const { vue, appels, carte } = monter("/flux", {
    flux: [lettre(1, "A", 40), lettre(2, "B", 30), lettre(1, "C", 20)],
  });
  await vue.findByRole("article", { name: "Lettre A" });
  // Chaque opération part sous un identifiant neuf : seul son contenu compte ici.
  const operations = () =>
    appels
      .filter((a) => a.url === "/api/v1/operations")
      .map(({ compte, corps }) => {
        const { id: _id, ...demande } = corps ?? {};
        return { compte, ...demande };
      });

  // Une lettre d’Alice : ni transfert ni décision sur son expéditeur depuis la boîte de Bob.
  const deAlice = await gestes(carte("A"));
  expect(deAlice.queryByRole("button", { name: "Transférer" })).toBeNull();
  expect(deAlice.queryByText(/^Lettres de/)).toBeNull();
  fireEvent.click(
    deAlice.getByRole("button", { name: "Supprimer cette lettre" }),
  );
  await waitFor(() =>
    expect(vue.queryByRole("article", { name: "Lettre A" })).toBeNull(),
  );
  expect(operations()).toEqual([
    { compte: "1", type: "corbeille", vue: "flux", cibles: ["A"] },
  ]);
  // Le focus rejoint la carte suivante.
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("data-fil")).toBe("2:B"),
  );

  const deBob = await gestes(carte("B"));
  deBob.getByRole("button", { name: "Transférer" });
  deBob.getByText("Lettres de info2@recette.test");
  fireEvent.click(deBob.getByRole("button", { name: "Mettre de côté" }));
  // Le focus part de la carte classée, la dernière.
  within(carte("C"))
    .getByRole("button", { name: /Lettre C/ })
    .focus();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  const deC = await gestes(carte("C"));
  fireEvent.click(
    deC.getByRole("button", { name: "Classer dans les Justificatifs" }),
  );
  // La dernière carte classée ailleurs part : le focus rejoint la précédente, sans
  // faire défiler la page.
  await waitFor(() =>
    expect(vue.queryByRole("article", { name: "Lettre C" })).toBeNull(),
  );
  expect(document.activeElement?.getAttribute("data-fil")).toBe("2:B");
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  await waitFor(() =>
    expect(operations().slice(1)).toEqual([
      {
        compte: "2",
        type: "marquer_pile",
        vue: "flux",
        cibles: ["B"],
        pile: "de_cote",
      },
      {
        compte: "1",
        type: "changer_destination",
        vue: "flux",
        cibles: ["C"],
        vers: "justificatifs",
      },
    ]),
  );
});

it("transfère par F la seule lettre de la boîte de l’onglet", async () => {
  const { vue, carte } = monter("/flux", {
    flux: [lettre(1, "A", 40), lettre(2, "B", 30)],
  });
  await vue.findByRole("article", { name: "Lettre A" });
  const entete = (id: string) =>
    within(carte(id)).getByRole("button", { name: new RegExp(`Lettre ${id}`) });
  entete("A").focus();
  fireEvent.keyDown(document.body, { key: "f" });
  expect(location.pathname).toBe("/flux");
  entete("B").focus();
  fireEvent.keyDown(document.body, { key: "f" });
  await waitFor(() => expect(location.pathname).toMatch(/^\/ecrire\//));
  expect(history.state?.retour).toBe("/flux");
});

it("marque les nouveautés de chaque boîte depuis la visite précédente de son Flux", async () => {
  // La lettre de Bob date de sa visite précédente : elle n’est plus nouvelle.
  const { vue } = monter(
    "/flux",
    { flux: [lettre(1, "A", 40), lettre(2, "B", 30), lettre(1, "C", 20)] },
    { visites: { "1": 10, "2": 30 } },
  );
  await vue.findByRole("article", { name: "Lettre A" });
  const repere = await vue.findByText("Nouveau depuis votre dernière visite");
  const cartes = repere.closest("ul") as HTMLElement;
  expect(
    Array.from(
      cartes.children,
      (li) => li.getAttribute("data-carte") ?? li.textContent,
    ),
  ).toEqual(["Nouveau depuis votre dernière visite", "1:A", "", "2:B", "1:C"]);
});

it("dans une seule boîte, chaque liste offre le retour explicite à toutes les boîtes", async () => {
  const { vue, appels, portee } = monter(
    "/flux",
    { flux: [lettre(1, "A", 40), lettre(2, "B", 30)] },
    { filtre: true },
  );
  await vue.findByRole("article", { name: "Lettre B" });
  expect(vue.queryByRole("article", { name: "Lettre A" })).toBeNull();
  await waitFor(() => expect(portee(bob)).toBeDefined());
  fireEvent.click(
    vue.getByRole("button", { name: "Revenir à toutes les boîtes" }),
  );
  await vue.findByRole("article", { name: "Lettre A" });
  expect(location.pathname).toBe("/flux");
  expect(portee("Toutes les boîtes")).toBeDefined();
  expect(appels.map((a) => a.url)).toContain("/api/v1/views/flux?unifiee=1");
});

it("réunit les Justificatifs d’un trait, chaque ligne ouverte sur sa lettre dans sa boîte", async () => {
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  const { vue, etiquettes, portee } = monter("/justificatifs", {
    justificatifs: [lettre(1, "R", 50), lettre(2, "S", 60, false)],
  });
  await vue.findByText("Lettre R");
  expect(portee("Toutes les boîtes")).toBeDefined();
  // Lus ou non, du plus récent au plus ancien, sans sections.
  expect(
    Array.from(
      vue.container.querySelectorAll<HTMLElement>("[data-fil]"),
      (l) => l.dataset.fil,
    ),
  ).toEqual(["2:S", "1:R"]);
  expect(etiquettes()).toEqual([bob, alice]);
  expect(vue.queryByRole("heading", { name: /Déjà vus/ })).toBeNull();
  fireEvent.click(vue.getByText("Lettre R"));
  await waitFor(() =>
    expect(changer).toHaveBeenCalledWith(1, "/fil/R/message/1-1-50"),
  );
  fireEvent.click(vue.getByText("Lettre S"));
  await waitFor(() => expect(location.pathname).toBe("/fil/S/message/2-1-60"));
  expect(history.state?.retour).toBe("/justificatifs");
});

it.each([
  ["/de-cote", "de_cote"],
  ["/repondre-plus-tard", "repondre_plus_tard"],
])("réunit la pile %s de toutes les boîtes", async (chemin, vue) => {
  const ecran = monter(chemin, {
    [vue]: [lettre(1, "P", 50), lettre(2, "Q", 40)],
  });
  await ecran.vue.findByText("Lettre P");
  ecran.vue.getByText("Lettre Q");
  expect(ecran.portee("Toutes les boîtes")).toBeDefined();
  expect(ecran.etiquettes()).toEqual([alice, bob]);
  expect(ecran.appels.map((a) => a.url)).toContain(
    `/api/v1/views/${vue}?unifiee=1`,
  );
});

it("supprime la seule lettre du Flux réuni sans chercher de voisine", async () => {
  const erreurs = vi.spyOn(console, "error");
  const { vue, carte } = monter("/flux", { flux: [lettre(1, "A", 40)] });
  await vue.findByRole("article", { name: "Lettre A" });
  const menu = await gestes(carte("A"));
  fireEvent.click(menu.getByRole("button", { name: "Supprimer cette lettre" }));
  await waitFor(() =>
    expect(vue.queryByRole("article", { name: "Lettre A" })).toBeNull(),
  );
  expect(erreurs).not.toHaveBeenCalled();
});

it("depuis la Réception d’une seule boîte, revient à la Réception réunie", async () => {
  const { vue, appels, portee } = monter(
    "/reception/boite",
    { reception: [lettre(1, "A", 40), lettre(2, "B", 30)] },
    { filtre: true },
  );
  await vue.findByText("Lettre B");
  fireEvent.click(
    await vue.findByRole("button", { name: "Revenir à toutes les boîtes" }),
  );
  await vue.findByText("Lettre A");
  expect(location.pathname).toBe("/reception");
  expect(portee("Toutes les boîtes")).toBeDefined();
  expect(appels.map((a) => a.url)).toContain(
    "/api/v1/views/reception?unifiee=1",
  );
});

it("choisir une boîte depuis les Justificatifs réunis y montre ses seuls Justificatifs", async () => {
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  const { vue, appels, portee } = monter("/justificatifs", {
    justificatifs: [lettre(1, "R", 50), lettre(2, "S", 60)],
  });
  await vue.findByText("Lettre R");
  const boites = async () =>
    within(
      await vue.findByRole("list", {
        name: "Boîtes réunies dans Justificatifs",
      }),
    );
  // La boîte d’Alice s’ouvre dans sa page, sur ses Justificatifs.
  fireEvent.click(
    (await boites()).getByRole("button", { name: new RegExp(alice) }),
  );
  await waitFor(() =>
    expect(changer).toHaveBeenCalledWith(1, "/justificatifs"),
  );
  expect(onglet.receptionDeLOnglet()).toBe("filtre");
  // Celle de Bob, la boîte de l’onglet, montre ici ses seuls Justificatifs.
  choisirReception("toutes");
  fireEvent.click(
    (await boites()).getByRole("button", { name: new RegExp(bob) }),
  );
  await waitFor(() => expect(portee(bob)).toBeDefined());
  await waitFor(() => expect(vue.queryByText("Lettre R")).toBeNull());
  await vue.findByText("Lettre S");
  expect(location.pathname).toBe("/justificatifs");
  expect(appels.map((a) => a.url)).toContain("/api/v1/views/justificatifs");
});

it("dit qu’une liste réunie charge, puis qu’elle est indisponible", async () => {
  const reponse = reponseRetenue<Response>();
  const { vue } = monter(
    "/justificatifs",
    {},
    { reunies: () => reponse.promise },
  );
  await vue.findByText("Chargement des fils…");
  reponse.resolve(new Response(null, { status: 500 }));
  await vue.findByText(/Cette liste réunie est indisponible\./);
  expect(vue.queryByText("Chargement des fils…")).toBeNull();
});

it("ne rappelle les nouveaux expéditeurs qu’en tête de la Réception réunie", async () => {
  const ecran = monter(
    "/justificatifs",
    { justificatifs: [lettre(1, "R", 50)] },
    { enAttente: 2 },
  );
  await ecran.vue.findByText("Lettre R");
  expect(
    ecran.vue.queryByRole("button", { name: /^Nouveaux expéditeurs/ }),
  ).toBeNull();
  ecran.vue.unmount();
  const reception = monter(
    "/reception",
    { reception: [lettre(1, "A", 40)] },
    { enAttente: 2 },
  );
  await reception.vue.findByRole("button", {
    name: `Nouveaux expéditeurs · ${alice} 2`,
  });
});

it("retrouve une liste réunie déjà suivie sans la redemander", async () => {
  const { vue, appels } = monter("/flux", {
    flux: [lettre(1, "A", 40)],
    justificatifs: [lettre(2, "S", 60)],
  });
  await vue.findByRole("article", { name: "Lettre A" });
  const demandes = () =>
    appels.filter((a) => a.url.startsWith("/api/v1/views/flux")).length;
  const avant = demandes();
  history.pushState(null, "", "/justificatifs");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await vue.findByText("Lettre S");
  history.pushState(null, "", "/flux");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await vue.findByRole("article", { name: "Lettre A" });
  expect(demandes()).toBe(avant);
});

it("retrouve toutes les boîtes depuis les cartes et ouvre chaque fil dans la sienne", async () => {
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  const { vue, etiquettes } = monter(
    "/repondre-plus-tard",
    { repondre_plus_tard: [lettre(1, "P", 50), lettre(2, "Q", 40)] },
    { filtre: true },
  );
  await vue.findByText("Lettre Q");
  expect(vue.queryByText("Lettre P")).toBeNull();
  fireEvent.click(
    await vue.findByRole("button", { name: "Revenir à toutes les boîtes" }),
  );
  fireEvent.click(await vue.findByText("Lettre P"));
  await waitFor(() =>
    expect(changer).toHaveBeenCalledWith(1, "/fil/P/message/1-1-50"),
  );
  expect(etiquettes()).toEqual([alice, bob]);
  expect(vue.queryByRole("link", { name: "Répondre à la suite" })).toBeNull();
  fireEvent.click(vue.getByText("Lettre Q"));
  await waitFor(() => expect(location.pathname).toBe("/fil/Q/message/2-1-40"));
  expect(history.state?.retour).toBe("/repondre-plus-tard");
});
