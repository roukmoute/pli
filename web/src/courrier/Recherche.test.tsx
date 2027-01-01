import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import receptionVide from "../../tests/reception-vide.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { croiser, oublierVeilles, Veille } from "../../tests/veille";
import App from "../App";
import * as cache from "../sync/cache";
import { choisirReception, confirmerBoite } from "../sync/onglet";
import type { PageRecherche, Resultat } from "../sync/recherche";
import * as session from "../sync/session";

ouvrirLesDialogues();
const dossiers = {
  folders: [
    { id: 8, path: "Études", role: null, hidden: false },
    { id: 9, path: "Études/2026", role: null, hidden: false },
  ],
};

// Midi le 1er janvier 2025 à l’heure locale : la date affichée ne dépend pas du fuseau.
const MIDI = new Date(2025, 0, 1, 12).getTime() / 1000;

function resultat(fil: string, plus: Partial<Resultat> = {}): Resultat {
  return {
    fil,
    message: `8-1-${fil.length}`,
    objet: `Lettre ${fil}`,
    expediteur: { nom: "Noa", adresse: "noa@recette.test" },
    extrait: `Extrait ${fil}`,
    date: MIDI,
    non_lu: false,
    trouvees: 1,
    dossier: 8,
    ...plus,
  };
}

type Repondre = (url: URL, compte: number) => Promise<Response> | Response;

/** Page de résultats qui répond exactement à la recherche reçue. */
function page(
  url: URL,
  resultats: Resultat[],
  plus: Partial<PageRecherche> = {},
) {
  const lu = (cle: string) => url.searchParams.get(cle);
  const borne = (cle: string) => (lu(cle) === null ? null : Number(lu(cle)));
  return Response.json({
    compte: 3,
    requete: lu("requete"),
    perimetre: lu("perimetre"),
    sous_dossiers: lu("sous_dossiers") === "1",
    inclure_tri: lu("inclure_tri") === "1",
    filtres: {
      expediteur: lu("expediteur"),
      destinataire: lu("destinataire"),
      objet: lu("objet"),
      texte: lu("texte"),
      piece: lu("piece"),
      aussi: lu("aussi"),
      sans: lu("sans"),
      expression: lu("expression"),
      pieces: lu("pieces") === "1",
      depuis: borne("depuis"),
      avant: borne("avant"),
    },
    en_ligne: lu("en_ligne") === "1" ? "complete" : null,
    resultats,
    curseur_suivant: null,
    couverture: { import_en_cours: false, lettres: 2, textes: 2 },
    ...plus,
  });
}

function ouvrir(
  chercher: Repondre,
  chemin = "/",
  options: {
    plusieurs?: boolean;
    autreCatalogue?: (compte: number) => Response | Promise<Response>;
    passage?: (url: URL, init?: RequestInit) => Response | Promise<Response>;
    operation?: (
      intention: {
        type: string;
        cibles: string[];
        vue: string;
      },
      compte: number,
    ) => Response | Promise<Response>;
    catalogue?: unknown;
  } = {},
) {
  window.history.replaceState(null, "", chemin);
  const recherches: URL[] = [];
  vi.stubGlobal(
    "fetch",
    async (adresse: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(adresse), "http://pli.test");
      const compte = Number(new Headers(init?.headers).get("X-Pli-Compte"));
      if (url.pathname === "/api/v1/search") {
        recherches.push(url);
        return chercher(url, compte);
      }
      if (url.pathname.endsWith("/snippet") && options.passage)
        return options.passage(url, init);
      if (url.pathname === "/api/v1/operations" && options.operation)
        return options.operation(JSON.parse(String(init?.body)), compte);
      switch (url.pathname) {
        case "/api/v1/session":
          return Response.json({
            account_id: 3,
            plusieurs_boites: options.plusieurs,
            address: "noa@recette.test",
            expires_at: Math.floor(Date.now() / 1000) + 300,
          });
        case "/api/v1/accounts":
          return Response.json({
            boites: [
              { id: 3, adresse: "noa@recette.test", libelle: "Maison" },
              { id: 5, adresse: "pro@recette.test", libelle: "Atelier" },
            ],
          });
        case "/api/v1/views/reception":
          return Response.json(receptionVide);
        case "/api/v1/folders":
          if (compte === 5 && options.autreCatalogue)
            return options.autreCatalogue(compte);
          return Response.json(options.catalogue ?? dossiers);
        case "/api/v1/folders/8/messages":
          return Response.json({
            ...receptionVide,
            vue: undefined,
            dossier: 8,
          });
        default:
          return Response.json(
            { code: "absent", message: "Absent." },
            { status: 404 },
          );
      }
    },
  );
  const view = render(() => <App />);
  return { view, recherches };
}

async function loupe(view: ReturnType<typeof render>, perimetre = "Réception") {
  const bouton = await view.findByRole("button", { name: "Rechercher" });
  fireEvent.click(bouton);
  const entete = bouton.closest("header") as HTMLElement;
  await waitFor(() =>
    expect(bouton.getAttribute("aria-expanded")).toBe("true"),
  );
  const champ = await within(entete).findByRole("searchbox", {
    name: `Rechercher dans ${perimetre}`,
  });
  await waitFor(() => expect(document.activeElement).toBe(champ));
  return { bouton, champ };
}

afterEach(() => {
  choisirReception("toutes");
  confirmerBoite();
  oublierVeilles();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it("surligne le passage en ligne dès que la lettre est visible, sans l’ouvrir ni relancer la recherche", async () => {
  vi.stubGlobal("IntersectionObserver", Veille);
  const attente = reponseRetenue();
  const passage = vi.fn((_url: URL, _init?: RequestInit) => attente.promise);
  const { view, recherches } = ouvrir(
    (url) =>
      page(url, [
        resultat("visite", {
          distant: true,
          non_lu: true,
          extrait: "Bonjour",
          message: "8-1-2",
        }),
        resultat("local", { extrait: "Châteaux de la Loire" }),
      ]),
    "/recherche?requete=chateau&perimetre=reception&sans=bleu&en_ligne=1",
    { passage },
  );
  const lettre = await view.findByRole("button", { name: /Lettre visite/ });
  expect(lettre.textContent).toContain("Bonjour");
  expect(passage).not.toHaveBeenCalled();
  croiser(view.container, true);
  await waitFor(() => expect(passage).toHaveBeenCalledTimes(1));
  const [url, init] = passage.mock.calls[0];
  expect(url.pathname).toBe("/api/v1/messages/8-1-2/snippet");
  expect(url.search).toBe(recherches[0].search);
  expect(init?.headers).toMatchObject({ "X-Pli-Compte": "3" });
  attente.resolve(Response.json("…Visite du Château <b>demain</b>."));
  await waitFor(() =>
    expect(lettre.querySelector("mark")?.textContent).toBe("Château"),
  );
  expect(lettre.querySelector("b")).toBeNull();
  expect(lettre.textContent).not.toContain("Bonjour");
  expect(lettre.dataset.nonLu).toBe("oui");
  expect(recherches).toHaveLength(1);
});

it("ignore les demandes de passage si la page vient d’une autre boîte", async () => {
  const passage = vi.fn(() => Response.json("détail confidentiel"));
  const { view } = ouvrir(
    (url) => page(url, [resultat("visite", { distant: true })], { compte: 4 }),
    "/recherche?requete=visite&perimetre=reception&en_ligne=1",
    { passage },
  );
  await view.findByRole("button", { name: /Lettre visite/ });
  expect(passage).not.toHaveBeenCalled();
});

it("annule les extraits de la recherche précédente", async () => {
  const attente = reponseRetenue();
  const passage = vi.fn((_url: URL, _init?: RequestInit) => attente.promise);
  const { view } = ouvrir(
    (url) =>
      page(url, [
        resultat("visite", { distant: url.searchParams.has("en_ligne") }),
      ]),
    "/recherche?requete=visite&perimetre=reception&en_ligne=1",
    { passage },
  );
  await waitFor(() => expect(passage).toHaveBeenCalledTimes(1));
  const signal = passage.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  fireEvent.input(
    view.getByRole("searchbox", { name: "Rechercher dans Réception" }),
    { target: { value: "demain" } },
  );
  await waitFor(() => expect(signal?.aborted).toBe(true));
  attente.resolve(Response.json("la visite précédente"));
  await waitFor(() => expect(location.search).toContain("requete=demain"));
  expect(view.queryByText(/précédente/)).toBeNull();
  expect(passage).toHaveBeenCalledTimes(1);
});

it("ouvre le champ dans la barre et propose les premiers résultats dès la saisie", async () => {
  const { view, recherches } = ouvrir((url) =>
    page(url, [
      resultat("a", { non_lu: true, trouvees: 2 }),
      resultat("b", {
        tri: "refuse",
        objet: "",
        expediteur: { nom: null, adresse: null },
      }),
    ]),
  );
  const { bouton, champ } = await loupe(view);
  expect(bouton.getAttribute("aria-expanded")).toBe("true");
  expect(view.queryByRole("button", { name: "Tous les résultats" })).toBeNull();
  expect(view.queryByText("Recherches récentes")).toBeNull();
  fireEvent.input(champ, { target: { value: "  fact " } });
  const liste = await view.findByRole("list", { name: "Résultats" });
  expect(recherches.map((url) => url.search)).toEqual([
    "?requete=fact&perimetre=reception&taille=5",
  ]);
  const [premier, second] = within(liste).getAllByRole("button");
  expect(premier.textContent).toBe(
    "Non lu" +
      "Noa" +
      "Lettre a" +
      "2 lettres trouvées dans ce fil" +
      "01/01/2025",
  );
  expect(premier.dataset.nonLu).toBe("oui");
  expect(second.textContent).toBe(
    "Lu" + "Expéditeur inconnu" + "Sans objet" + "Refusé au tri" + "01/01/2025",
  );
  expect(second.dataset.nonLu).toBeUndefined();
  expect(
    view.getByRole("button", { name: "Tous les résultats" }),
  ).toHaveProperty("disabled", false);
  // Une saisie sans lettre ni chiffre efface la liste sans rien demander.
  fireEvent.input(champ, { target: { value: " ?! " } });
  await waitFor(() =>
    expect(view.queryByRole("list", { name: "Résultats" })).toBeNull(),
  );
  expect(recherches).toHaveLength(1);
  // Échap referme la recherche et rend le focus à la loupe.
  const focus = vi.spyOn(bouton, "focus");
  fireEvent.keyDown(champ, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(bouton));
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(view.queryByPlaceholderText(/^Rechercher dans/)).toBeNull();
  expect(bouton.getAttribute("aria-expanded")).toBe("false");
  // « Effacer la recherche » fait de même.
  const { champ: rouvert } = await loupe(view);
  rouvert.blur();
  fireEvent.click(view.getByRole("button", { name: "Effacer la recherche" }));
  await waitFor(() => expect(document.activeElement).toBe(bouton));
  expect(view.queryByPlaceholderText(/^Rechercher dans/)).toBeNull();
});

it("referme la recherche au clic ou au focus extérieur sans détourner le focus", async () => {
  const { view, recherches } = ouvrir((url) => page(url, []));
  const ecouter = vi.spyOn(document, "addEventListener");
  const retirer = vi.spyOn(document, "removeEventListener");
  const { bouton, champ } = await loupe(view);
  fireEvent.pointerDown(champ);
  fireEvent.input(champ, { target: { value: "brouillon" } });
  const effacer = view.getByRole("button", { name: "Effacer la recherche" });
  effacer.focus();
  expect(document.activeElement).toBe(effacer);
  const menu = view.getByRole("button", { name: "Menu" });
  // Un composant extérieur peut arrêter la propagation avant le retour au document.
  menu.addEventListener("focusin", (e) => e.stopPropagation());
  menu.focus();
  await waitFor(() => expect(view.queryByRole("searchbox")).toBeNull());
  expect(document.activeElement).toBe(menu);
  for (const type of ["pointerdown", "focusin"]) {
    const appels = ecouter.mock.calls.filter(([nom]) => nom === type);
    expect(appels).toHaveLength(1);
    expect(retirer).toHaveBeenCalledWith(...appels[0]);
  }
  await loupe(view);
  expect(view.queryByText("Recherches récentes")).toBeNull();
  const principal = view.getByRole("main");
  principal.addEventListener("pointerdown", (e) => e.stopPropagation());
  fireEvent.pointerDown(principal);
  await waitFor(() => expect(view.queryByRole("searchbox")).toBeNull());
  expect(document.activeElement).not.toBe(bouton);
  expect(recherches).toHaveLength(0);
});

it("permet de relancer ou de retirer les cinq dernières recherches validées de la boîte", async () => {
  const { view, recherches } = ouvrir(
    (url) => page(url, [resultat(url.searchParams.get("requete") ?? "")]),
    "/reception",
  );
  await view.findByRole("heading", { name: "Réception" });
  const historique = () =>
    view.getByRole("list", { name: "Recherches récentes" });
  for (const mot of [
    "été",
    "jardin",
    "dossier",
    "gare",
    "train",
    "noa",
    "gare",
  ]) {
    const { champ } = await loupe(view);
    fireEvent.input(champ, { target: { value: `  ${mot} ` } });
    await waitFor(() =>
      expect(view.queryByText("Recherches récentes")).toBeNull(),
    );
    fireEvent.keyDown(champ, { key: "Enter" });
    await view.findByRole("button", { name: new RegExp(`Lettre ${mot}`) });
  }
  const { champ } = await loupe(view);
  const lignes = within(historique()).getAllByRole("listitem");
  expect(lignes).toHaveLength(5);
  ["gare", "noa", "train", "dossier", "jardin"].forEach((name, i) => {
    expect(within(lignes[i]).getByRole("button", { name })).toBeTruthy();
  });
  const oublie = view.getByRole("button", {
    name: "Retirer des recherches récentes gare",
  });
  oublie.focus();
  fireEvent.click(oublie);
  await waitFor(() => expect(document.activeElement).toBe(champ));
  expect(within(historique()).queryByText("gare")).toBeNull();
  expect(recherches).toHaveLength(7);
  fireEvent.click(within(historique()).getByRole("button", { name: "jardin" }));
  await waitFor(() =>
    expect(location.search).toBe("?requete=jardin&perimetre=reception"),
  );
  expect(champ.isConnected).toBe(false);
});

it("garde les résultats de la dernière saisie quand une réponse arrive en retard", async () => {
  const lente = reponseRetenue();
  const { view } = ouvrir((url) =>
    url.searchParams.get("requete") === "jardin"
      ? lente.promise
      : page(url, [resultat("facture")]),
  );
  const { champ } = await loupe(view);
  fireEvent.input(champ, { target: { value: "jardin" } });
  await view.findByText("Recherche en cours…");
  expect(view.queryByText(/Aucun résultat/)).toBeNull();
  fireEvent.input(champ, { target: { value: "facture" } });
  await view.findByRole("button", { name: /Lettre facture/ });
  lente.resolve(
    page(new URL("http://pli.test/?requete=jardin&perimetre=reception"), [
      resultat("jardin"),
    ]),
  );
  await new Promise((fin) => setTimeout(fin, 50));
  expect(view.queryByRole("button", { name: /Lettre jardin/ })).toBeNull();
  expect(view.getByRole("button", { name: /Lettre facture/ })).toBeTruthy();
});

it("n’annonce aucun résultat qu’une fois la recherche terminée, avec son périmètre", async () => {
  const retenue = reponseRetenue();
  const { view } = ouvrir(() => retenue.promise, "/dossier/8");
  const { champ } = await loupe(view, "Études");
  fireEvent.input(champ, { target: { value: "rien" } });
  await view.findByText("Recherche en cours…");
  expect(view.queryByText(/Aucun résultat/)).toBeNull();
  retenue.resolve(
    page(new URL("http://pli.test/?requete=rien&perimetre=dossier/8"), []),
  );
  await view.findByText("Aucun résultat dans Études.");
});

it("signale une recherche qui n’aboutit pas", async () => {
  const { view } = ouvrir(() =>
    Response.json({ code: "x", message: "Panne." }, { status: 503 }),
  );
  const { champ } = await loupe(view);
  fireEvent.input(champ, { target: { value: "facture" } });
  await view.findByText("La recherche n’a pas abouti.");
});

it("ouvre la lettre précise trouvée dans son fil", async () => {
  const { view } = ouvrir(
    (url) => page(url, [resultat("fil a", { message: "8-1-4" })]),
    "/dossier/8",
  );
  const { bouton, champ } = await loupe(view, "Études");
  fireEvent.input(champ, { target: { value: "lettre" } });
  fireEvent.click(await view.findByRole("button", { name: /Lettre fil a/ }));
  await waitFor(() =>
    expect(location.pathname).toBe("/fil/fil%20a/message/8-1-4"),
  );
  expect(view.queryByPlaceholderText(/^Rechercher dans/)).toBeNull();
  expect(document.activeElement).not.toBe(bouton);
  expect(history.state).toMatchObject({
    retour: "/dossier/8",
    origine: "dossier/8",
  });
});

it("mène une lettre retenue par le tri à l’écran de sa décision", async () => {
  const { view } = ouvrir(
    (url) => page(url, [resultat("attente", { tri: "en_attente" })]),
    "/nouveaux-expediteurs",
  );
  const { champ } = await loupe(view, "Nouveaux expéditeurs");
  fireEvent.input(champ, { target: { value: "lettre" } });
  const ligne = await view.findByRole("button", { name: /Lettre attente/ });
  expect(ligne.textContent).toContain("En attente de tri");
  fireEvent.click(ligne);
  await waitFor(() => expect(location.pathname).toBe("/nouveaux-expediteurs"));
  expect(history.state?.origine).toBeUndefined();
});

it("ouvre tous les résultats, les complète et rend la vue d’origine en effaçant", async () => {
  const { view, recherches } = ouvrir((url) => {
    if (url.searchParams.get("curseur") === "c1")
      return page(url, [resultat("c")]);
    if (url.searchParams.get("inclure_tri") === "1")
      return page(url, [resultat("refus", { tri: "refuse" })]);
    return page(url, [resultat("a"), resultat("bb")], {
      curseur_suivant: "c1",
      couverture: { import_en_cours: true, lettres: 40, textes: 12 },
    });
  });
  const { bouton, champ } = await loupe(view);
  fireEvent.input(champ, { target: { value: "facture" } });
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.keyDown(champ, { key: "Enter" });
  await view.findByRole("heading", { name: "Résultats" });
  expect(location.pathname + location.search).toBe(
    "/recherche?requete=facture&perimetre=reception",
  );
  expect(document.activeElement).not.toBe(bouton);
  await view.findByText("Extrait bb");
  // J, K et les flèches parcourent les résultats, comme les lignes d’une liste.
  const resultats = Array.from(
    view.container.querySelectorAll<HTMLElement>("main [data-resultat]"),
  );
  expect(resultats).toHaveLength(2);
  expect(fireEvent.keyDown(document.body, { key: "j" })).toBe(false);
  expect(document.activeElement).toBe(resultats[0]);
  fireEvent.keyDown(resultats[0], { key: "ArrowDown" });
  expect(document.activeElement).toBe(resultats[1]);
  fireEvent.keyDown(resultats[1], { key: "k" });
  expect(document.activeElement).toBe(resultats[0]);
  expect((await view.findByRole("note")).textContent).toBe(
    "Import en cours : des lettres manquent encore à la recherche. " +
      "Texte des lettres indexé : 12/40.",
  );
  const plus = view.getByRole("button", { name: "Plus de résultats" });
  expect(plus.getAttribute("aria-busy")).toBe("false");
  expect(
    view.queryByText("Impossible de charger la suite des résultats."),
  ).toBeNull();
  fireEvent.click(plus);
  await view.findByRole("button", { name: /Lettre c/ });
  expect(view.queryByRole("button", { name: "Plus de résultats" })).toBeNull();
  expect(recherches.at(-1)?.searchParams.get("curseur")).toBe("c1");
  // Le tri s’ajoute sur demande explicite.
  fireEvent.click(
    view.getByRole("checkbox", {
      name: "Inclure les expéditeurs en attente ou refusés",
    }),
  );
  await view.findByRole("button", { name: /Lettre refus/ });
  expect(location.search).toBe("?requete=facture&perimetre=reception&tri=1");
  expect(view.queryByRole("note")).toBeNull();
  // Effacer la recherche rend la Réception d’où elle est partie.
  fireEvent.click(view.getByRole("button", { name: "Effacer la recherche" }));
  await waitFor(() => expect(location.pathname).toBe("/"));
});

it("affine la recherche depuis sa page sans couper la saisie", async () => {
  const { view, recherches } = ouvrir(
    (url) => page(url, [resultat(url.searchParams.get("requete") ?? "")]),
    "/recherche?requete=facture&perimetre=dossier%2F8",
  );
  const champ = await view.findByRole("searchbox", {
    name: "Rechercher dans Études",
  });
  expect((champ as HTMLInputElement).value).toBe("facture");
  await view.findByRole("button", { name: /Lettre facture/ });
  const empile = vi.spyOn(window.history, "pushState");
  fireEvent.input(champ, { target: { value: "jardin " } });
  await waitFor(() =>
    expect(location.search).toBe("?requete=jardin&perimetre=dossier%2F8"),
  );
  await view.findByRole("button", { name: /Lettre jardin/ });
  expect((champ as HTMLInputElement).value).toBe("jardin ");
  // Affiner remplace la page dans l’historique.
  expect(empile).not.toHaveBeenCalled();
  fireEvent.input(champ, { target: { value: " ! " } });
  await new Promise((fin) => setTimeout(fin, 400));
  expect(location.search).toBe("?requete=jardin&perimetre=dossier%2F8");
  expect(recherches).toHaveLength(2);
  // La loupe de l’en-tête cherche dans le même périmètre et remplace la recherche.
  const { bouton, champ: rapide } = await loupe(view, "Études");
  fireEvent.input(rapide, { target: { value: "devis" } });
  await view.findByRole("button", { name: /Lettre devis/ });
  fireEvent.click(view.getByRole("button", { name: "Tous les résultats" }));
  await waitFor(() =>
    expect((view.getByRole("searchbox") as HTMLInputElement).value).toBe(
      "devis",
    ),
  );
  expect(document.activeElement).not.toBe(bouton);
  expect(empile).not.toHaveBeenCalled();
  // Sans page d’origine, effacer la recherche ouvre son dossier, à sa place.
  fireEvent.click(view.getByRole("button", { name: "Effacer la recherche" }));
  await waitFor(() => expect(location.pathname).toBe("/dossier/8"));
  expect(empile).not.toHaveBeenCalled();
});

it("annonce ce qui manque à l’index et ouvre un résultat depuis sa page", async () => {
  const { view } = ouvrir(
    (url) =>
      page(url, [resultat("a")], {
        couverture:
          url.searchParams.get("requete") === "import"
            ? { import_en_cours: true, lettres: 2, textes: 2 }
            : { import_en_cours: false, lettres: 5, textes: 2 },
      }),
    "/recherche?requete=import&perimetre=reception",
  );
  const note = await view.findByRole("note");
  expect(note.textContent).toBe(
    "Import en cours : des lettres manquent encore à la recherche. ",
  );
  window.history.pushState(
    null,
    "",
    "/recherche?requete=texte&perimetre=reception",
  );
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(() =>
    expect(view.getByRole("note").textContent).toBe(
      "Texte des lettres indexé : 2/5.",
    ),
  );
  // L’index étant incomplet, la messagerie a complété d’office ces résultats.
  await view.findByText("Résultats complétés par la messagerie.");
  fireEvent.click(view.getByRole("button", { name: /Lettre a/ }));
  await waitFor(() => expect(location.pathname).toBe("/fil/a/message/8-1-1"));
  expect(history.state).toMatchObject({
    retour: "/recherche?requete=texte&perimetre=reception&en_ligne=1",
    origine: "reception",
  });
});

it("au retour du fil, rend le focus au résultat ouvert, ou à celui qui a pris sa place", async () => {
  const banc = { presents: ["a", "b", "c"] };
  const { view } = ouvrir(
    (url) =>
      page(
        url,
        banc.presents.map((fil) => resultat(fil)),
      ),
    "/recherche?requete=lettre&perimetre=reception",
  );
  fireEvent.click(await view.findByRole("button", { name: /Lettre b/ }));
  await waitFor(() => expect(location.pathname).toMatch(/^\/fil\/b\//));
  window.history.back();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: /Lettre b/ }),
    ),
  );
  // Le fil ouvert a quitté les résultats : le suivant prend sa place et le focus.
  fireEvent.click(view.getByRole("button", { name: /Lettre b/ }));
  await waitFor(() => expect(location.pathname).toMatch(/^\/fil\/b\//));
  banc.presents = ["a", "c"];
  window.history.back();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: /Lettre c/ }),
    ),
  );
});

it("au retour d’un fil sorti d’une liste raccourcie, rend le focus au dernier résultat sans défiler", async () => {
  const banc = { presents: ["a", "b", "c", "d", "e"] };
  const { view } = ouvrir(
    (url) =>
      page(
        url,
        banc.presents.map((fil) => resultat(fil)),
      ),
    "/recherche?requete=lettre&perimetre=reception",
  );
  fireEvent.click(await view.findByRole("button", { name: /Lettre e/ }));
  await waitFor(() => expect(location.pathname).toMatch(/^\/fil\/e\//));
  // Le fil ouvert et sa place ont disparu : le dernier résultat prend le focus.
  banc.presents = ["a", "b", "c"];
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  window.history.back();
  const dernier = await waitFor(() => {
    const bouton = view.getByRole("button", { name: /Lettre c/ });
    expect(document.activeElement).toBe(bouton);
    return bouton;
  });
  expect(focus.mock.contexts.at(-1)).toBe(dernier);
  expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }]);
  focus.mockRestore();
});

it("rend le tri ou demande une saisie à une page de résultats ouverte directement", async () => {
  const echec = { fait: false };
  const { view } = ouvrir((url) => {
    if (url.searchParams.get("curseur")) {
      echec.fait = true;
      return Response.json({ code: "x", message: "Panne." }, { status: 503 });
    }
    return page(url, [resultat("a")], { curseur_suivant: "c1" });
  }, "/recherche?requete=lettre&perimetre=tri");
  await view.findByRole("heading", { name: "Résultats" });
  await view.findByRole("button", { name: /Lettre a/ });
  expect(view.queryByRole("note")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Plus de résultats" }));
  await view.findByText("Impossible de charger la suite des résultats.");
  expect(echec.fait).toBe(true);
  const empile = vi.spyOn(window.history, "pushState");
  fireEvent.click(view.getByRole("button", { name: "Effacer la recherche" }));
  await waitFor(() => expect(location.pathname).toBe("/nouveaux-expediteurs"));
  expect(empile).not.toHaveBeenCalled();
  window.history.pushState(null, "", "/recherche?perimetre=flux");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await view.findByText("Saisissez un mot à chercher.");
});

/** Secondes de minuit, heure locale, d’un jour. */
function minuit(annee: number, mois: number, jour: number) {
  return new Date(annee, mois - 1, jour).getTime() / 1000;
}

it("applique les critères du panneau avancé et les retire un par un", async () => {
  const { view, recherches } = ouvrir(
    (url) => page(url, [resultat("a")]),
    "/recherche?requete=rapport&perimetre=dossier%2F8",
  );
  const ligne = await view.findByRole("button", { name: /Lettre a/ });
  // Dans un seul dossier, la ligne ne dit pas son dossier.
  expect(ligne.textContent).toBe("LuLettre aNoa – Extrait a" + "01/01/2025");
  expect(view.getByRole("form", { name: "Recherche avancée" })).toBeTruthy();
  const portee = view.getByLabelText(/^Chercher dans/) as HTMLSelectElement;
  expect(
    within(portee)
      .getAllByRole("option")
      .map(
        (option) =>
          `${option.textContent}=${(option as HTMLOptionElement).value}`,
      ),
  ).toEqual([
    "Réception=reception",
    "Flux=flux",
    "Justificatifs=justificatifs",
    "Favoris=favoris",
    "Répondre plus tard=repondre_plus_tard",
    "De côté=de_cote",
    "Tous les dossiers=tout",
    "Études=dossier/8",
    "Études/2026=dossier/9",
  ]);
  expect(portee.value).toBe("dossier/8");
  const saisir = (libelle: string, valeur: string) =>
    fireEvent.input(view.getByLabelText(libelle), {
      target: { value: valeur },
    });
  saisir("Expéditeur", " noa ");
  saisir("Destinataire", "léa");
  saisir("Objet", "!!");
  saisir("Reçue depuis le", "2026-12-01");
  saisir("Reçue jusqu’au", "2026-12-10");
  fireEvent.click(view.getByLabelText("Avec une pièce jointe"));
  fireEvent.change(portee, { target: { value: "dossier/9" } });
  fireEvent.click(view.getByLabelText("Avec les sous-dossiers"));
  const empile = vi.spyOn(window.history, "pushState");
  fireEvent.click(view.getByRole("button", { name: "Appliquer les critères" }));
  await waitFor(() =>
    expect(location.search).toBe(
      "?requete=rapport&perimetre=dossier%2F9&sous_dossiers=1&expediteur=noa" +
        "&destinataire=l%C3%A9a&pieces=1&depuis=2026-12-01&jusqua=2026-12-10",
    ),
  );
  expect(empile).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(recherches.at(-1)?.search).toBe(
      "?requete=rapport&perimetre=dossier%2F9&sous_dossiers=1&expediteur=noa" +
        `&destinataire=l%C3%A9a&pieces=1&depuis=${minuit(2026, 12, 1)}` +
        `&avant=${minuit(2026, 12, 11)}`,
    ),
  );
  // Dans un arbre de dossiers, chaque ligne dit le sien.
  await waitFor(() =>
    expect(view.getByRole("button", { name: /Lettre a/ }).textContent).toBe(
      "LuLettre aNoa – Extrait a" + "Études" + "01/01/2025",
    ),
  );
  const puces = await view.findByRole("list", { name: "Critères appliqués" });
  expect(
    within(puces)
      .getAllByRole("listitem")
      .map((puce) => puce.firstChild?.textContent),
  ).toEqual([
    "Expéditeur « noa »",
    "Destinataire « léa »",
    "Avec une pièce jointe",
    "Reçue depuis le 1 décembre 2026",
    "Reçue jusqu’au 10 décembre 2026",
    "Avec les sous-dossiers",
  ]);
  for (const [critere, adresse] of [
    [
      "Destinataire « léa »",
      "?requete=rapport&perimetre=dossier%2F9&sous_dossiers=1&expediteur=noa" +
        "&pieces=1&depuis=2026-12-01&jusqua=2026-12-10",
    ],
    [
      "Avec les sous-dossiers",
      "?requete=rapport&perimetre=dossier%2F9&expediteur=noa&pieces=1" +
        "&depuis=2026-12-01&jusqua=2026-12-10",
    ],
    [
      "Reçue depuis le 1 décembre 2026",
      "?requete=rapport&perimetre=dossier%2F9&expediteur=noa&pieces=1&jusqua=2026-12-10",
    ],
    [
      "Reçue jusqu’au 10 décembre 2026",
      "?requete=rapport&perimetre=dossier%2F9&expediteur=noa&pieces=1",
    ],
    [
      "Avec une pièce jointe",
      "?requete=rapport&perimetre=dossier%2F9&expediteur=noa",
    ],
  ]) {
    fireEvent.click(
      await view.findByRole("button", {
        name: `Retirer le critère ${critere}`,
      }),
    );
    await waitFor(() => expect(location.search).toBe(adresse));
  }
  // Vide, la saisie libre laisse chercher les champs du panneau.
  const champ = view.getByRole("searchbox", {
    name: "Rechercher dans Études/2026",
  });
  fireEvent.input(champ, { target: { value: " " } });
  await waitFor(() =>
    expect(location.search).toBe(
      "?requete=&perimetre=dossier%2F9&expediteur=noa",
    ),
  );
  expect(empile).not.toHaveBeenCalled();
  fireEvent.click(
    await view.findByRole("button", {
      name: "Retirer le critère Expéditeur « noa »",
    }),
  );
  await view.findByText("Saisissez un mot à chercher.");
});

it("explique une recherche sans résultat et propose de l’élargir", async () => {
  const { view } = ouvrir(
    (url) =>
      page(
        url,
        url.searchParams.get("perimetre") === "tout"
          ? [resultat("loin", { dossier: 9 })]
          : [],
      ),
    "/recherche?requete=rapport&perimetre=dossier%2F8&expediteur=noa&pieces=1" +
      "&depuis=2026-12-01",
  );
  const phrase = async (texte: string) =>
    waitFor(() =>
      expect(view.getByText(/^Aucun résultat dans/).textContent).toBe(texte),
    );
  await phrase(
    "Aucun résultat dans Études pour « rapport », expéditeur « noa », " +
      "avec une pièce jointe, reçue depuis le 1 décembre 2026.",
  );
  fireEvent.click(
    view.getByRole("button", { name: "Inclure les sous-dossiers" }),
  );
  await phrase(
    "Aucun résultat dans Études et ses sous-dossiers pour « rapport », " +
      "expéditeur « noa », avec une pièce jointe, reçue depuis le 1 décembre 2026.",
  );
  expect(
    view.queryByRole("button", { name: "Inclure les sous-dossiers" }),
  ).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Retirer les critères" }));
  await phrase(
    "Aucun résultat dans Études et ses sous-dossiers pour « rapport ».",
  );
  expect(location.search).toBe(
    "?requete=rapport&perimetre=dossier%2F8&sous_dossiers=1",
  );
  expect(
    view.queryByRole("button", { name: "Retirer les critères" }),
  ).toBeNull();
  fireEvent.click(
    view.getByRole("button", { name: "Chercher dans tous les dossiers" }),
  );
  await waitFor(() =>
    expect(location.search).toBe("?requete=rapport&perimetre=tout"),
  );
  // Dans tous les dossiers, chaque résultat dit son dossier.
  const ligne = await view.findByRole("button", { name: /Lettre loin/ });
  expect(ligne.textContent).toBe(
    "LuLettre loinNoa – Extrait loin" + "Études/2026" + "01/01/2025",
  );
  // Ouverte directement, la recherche dans tous les dossiers s’efface vers la Réception.
  fireEvent.click(view.getByRole("button", { name: "Effacer la recherche" }));
  await waitFor(() => expect(location.pathname).toBe("/reception"));
});

it("dit le périmètre d’une recherche par champs, sans rien proposer de plus large", async () => {
  const { view } = ouvrir(
    (url) => page(url, []),
    "/recherche?requete=&perimetre=tout&destinataire=lea",
  );
  await waitFor(() =>
    expect(view.getByText(/^Aucun résultat dans/).textContent).toBe(
      "Aucun résultat dans Tous les dossiers pour destinataire « lea ».",
    ),
  );
  expect(
    view.queryByRole("button", { name: /^Chercher dans tous/ }),
  ).toBeNull();
  expect(
    view.queryByRole("button", { name: "Retirer les critères" }),
  ).toBeNull();
  expect(
    view.queryByRole("button", { name: "Inclure les sous-dossiers" }),
  ).toBeNull();
});

it("poursuit d’office en ligne une recherche dont l’index est incomplet", async () => {
  const messagerie = { repond: false };
  const { view, recherches } = ouvrir(
    (url) =>
      page(url, [resultat("a")], {
        couverture: { import_en_cours: false, lettres: 5, textes: 2 },
        en_ligne:
          url.searchParams.get("en_ligne") === "1"
            ? messagerie.repond
              ? "complete"
              : "indisponible"
            : null,
      }),
    "/recherche?requete=jardin&perimetre=reception",
  );
  // L’index répond d’abord seul, puis la messagerie complète d’office.
  await waitFor(() =>
    expect(location.search).toBe(
      "?requete=jardin&perimetre=reception&en_ligne=1",
    ),
  );
  await view.findByText(
    "La messagerie n’a pas répondu : seuls les résultats de l’index sont affichés.",
  );
  expect(
    view.queryByRole("button", { name: "Poursuivre en ligne" }),
  ).toBeNull();
  messagerie.repond = true;
  fireEvent.click(view.getByRole("button", { name: "Réessayer en ligne" }));
  await view.findByText("Résultats complétés par la messagerie.");
  expect(view.getByRole("note").textContent).toBe(
    "Texte des lettres indexé : 2/5.",
  );
  expect(recherches.map((url) => url.searchParams.get("en_ligne"))).toEqual([
    null,
    "1",
    "1",
  ]);
  // Une nouvelle saisie repart de l’index, que la messagerie complète à son tour.
  fireEvent.input(
    view.getByRole("searchbox", { name: "Rechercher dans Réception" }),
    { target: { value: "tondeuse" } },
  );
  await waitFor(() =>
    expect(location.search).toBe(
      "?requete=tondeuse&perimetre=reception&en_ligne=1",
    ),
  );
  expect(
    recherches.slice(3).map((url) => url.searchParams.get("en_ligne")),
  ).toEqual([null, "1"]);
});

it("attend les résultats d’une recherche avant de juger son index", async () => {
  const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    // La recherche ne répond pas : rien n’est encore prêt à juger.
    const { view, recherches } = ouvrir(
      () => new Promise<Response>(() => {}),
      "/recherche?requete=jardin&perimetre=reception",
    );
    await waitFor(() => expect(recherches).toHaveLength(1));
    await view.findByRole("searchbox", { name: "Rechercher dans Réception" });
    expect(erreurs).not.toHaveBeenCalled();
    expect(location.search).toBe("?requete=jardin&perimetre=reception");
  } finally {
    erreurs.mockRestore();
  }
});

it("ne poursuit pas en ligne une recherche dont l’index a tout le texte", async () => {
  const { view, recherches } = ouvrir(
    (url) =>
      page(url, [resultat("a")], {
        couverture: { import_en_cours: false, lettres: 5, textes: 5 },
      }),
    "/recherche?requete=jardin&perimetre=reception",
  );
  await view.findByText("Lettre a");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(recherches.map((url) => url.searchParams.get("en_ligne"))).toEqual([
    null,
  ]);
  expect(location.search).toBe("?requete=jardin&perimetre=reception");
});

it("remplit le panneau avec la recherche affichée et n’étend aux sous-dossiers qu’un dossier", async () => {
  const criteres =
    "&expediteur=noa&destinataire=l%C3%A9a&objet=devis&texte=jardin&piece=plan" +
    "&pieces=1&depuis=2026-12-01&jusqua=2026-12-10";
  const { view } = ouvrir(
    (url) => page(url, [resultat("a")]),
    `/recherche?requete=rapport&perimetre=reception${criteres}`,
  );
  await view.findByRole("button", { name: /Lettre a/ });
  expect(view.getByRole("form", { name: "Recherche avancée" })).toBeTruthy();
  const valeur = (libelle: string) =>
    (view.getByLabelText(libelle) as HTMLInputElement).value;
  expect(
    [
      "Expéditeur",
      "Destinataire",
      "Objet",
      "Texte",
      "Nom de la pièce",
      "Reçue depuis le",
      "Reçue jusqu’au",
    ].map(valeur),
  ).toEqual([
    "noa",
    "léa",
    "devis",
    "jardin",
    "plan",
    "2026-12-01",
    "2026-12-10",
  ]);
  expect(
    (view.getByLabelText("Avec une pièce jointe") as HTMLInputElement).checked,
  ).toBe(true);
  const portee = () =>
    view.getByLabelText(/^Chercher dans/) as HTMLSelectElement;
  expect(portee().value).toBe("reception");
  // La recherche ne propose les sous-dossiers que pour un dossier précis.
  expect(view.queryByLabelText("Avec les sous-dossiers")).toBeNull();
  fireEvent.change(portee(), { target: { value: "tout" } });
  fireEvent.click(view.getByRole("button", { name: "Appliquer les critères" }));
  await waitFor(() =>
    expect(location.search).toBe(`?requete=rapport&perimetre=tout${criteres}`),
  );
  await waitFor(() => expect(portee().value).toBe("tout"));
  expect(view.queryByLabelText("Avec les sous-dossiers")).toBeNull();
  // Un dossier sans la case cochée reste seul.
  fireEvent.change(portee(), { target: { value: "dossier/8" } });
  fireEvent.click(view.getByRole("button", { name: "Appliquer les critères" }));
  await waitFor(() =>
    expect(location.search).toBe(
      `?requete=rapport&perimetre=dossier%2F8${criteres}`,
    ),
  );
});

it("filtre en cliquant sur un correspondant et garde le contexte et les passages", async () => {
  const { view, recherches } = ouvrir(
    (url) =>
      page(url, [
        resultat("a", {
          objet: "À l’atelier",
          extrait: "Un ATELIER demain",
          date: Date.now() / 1000,
          expediteur: { nom: "L’atelier", adresse: "a@atelier.test" },
        }),
        resultat("b", { distant: true }),
      ]),
    "/recherche?requete=atelier&perimetre=reception&sans=bleu",
  );
  const carte = await view.findByRole("button", {
    name: /Limiter à cet expéditeur/,
  });
  expect(carte.querySelectorAll("mark")).toHaveLength(2);
  const ligne = view.getByRole("button", { name: /À l’\s*atelier/ });
  expect(
    ligne
      .closest("li")
      ?.querySelector("[data-teinte]")
      ?.getAttribute("data-teinte"),
  ).toBe("1");
  expect(ligne.querySelector('[title="a@atelier.test"]')?.textContent).toBe(
    "L’atelier",
  );
  expect(
    Array.from(ligne.querySelectorAll("mark"), (m) => m.textContent),
  ).toEqual(["atelier", "atelier", "ATELIER"]);
  expect(ligne.querySelector("time")?.textContent).not.toContain(
    String(new Date().getFullYear()),
  );
  expect(view.getByText("Trouvé par la messagerie")).toBeTruthy();
  fireEvent.click(carte);
  const retirer = await view.findByRole("button", {
    name: /Retirer le critère Expéditeur.*a@atelier\.test/,
  });
  await waitFor(() =>
    expect(recherches.at(-1)?.searchParams.get("expediteur")).toBe(
      "a@atelier.test",
    ),
  );
  expect(recherches.at(-1)?.searchParams.get("sans")).toBe("bleu");
  expect(view.queryByText("Correspondants")).toBeNull();
  fireEvent.click(retirer);
  await view.findByRole("button", { name: /Limiter à cet expéditeur/ });
  expect(location.search).toBe(
    "?requete=atelier&perimetre=reception&sans=bleu",
  );
});

it("combine les critères, corrige les dates et resserre la requête depuis la barre", async () => {
  const { view, recherches } = ouvrir(
    (url) => page(url, [resultat("a")]),
    "/recherche?requete=plan&perimetre=reception",
  );
  await view.findByRole("button", { name: /Lettre a/ });
  const bouton = view.getByRole("button", { name: "Affiner les résultats" });
  expect(bouton.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(bouton);
  await waitFor(() =>
    expect(bouton.getAttribute("aria-expanded")).toBe("true"),
  );
  const remplir = (nom: string, value: string) =>
    fireEvent.input(view.getByLabelText(nom), { target: { value } });
  remplir("Aussi ces mots", "papier");
  remplir("Aucun de ces mots", "bois métal");
  remplir("Cette expression exacte", "de montage");
  remplir("Reçue depuis le", "2026-03-20");
  remplir("Reçue jusqu’au", "2026-03-19");
  const appliquer = () =>
    fireEvent.click(
      view.getByRole("button", { name: "Appliquer les critères" }),
    );
  appliquer();
  await view.findByText("La date de fin doit suivre la date de début.");
  expect(recherches).toHaveLength(1);
  remplir("Reçue jusqu’au", "2026-03-20");
  appliquer();
  await waitFor(() => expect(recherches).toHaveLength(2));
  expect(recherches[1].searchParams.get("aussi")).toBe("papier");
  expect(recherches[1].searchParams.get("expression")).toBe("de montage");
  expect(bouton.getAttribute("aria-expanded")).toBe("false");
  const champ = view.getByRole("searchbox") as HTMLInputElement;
  expect(champ.closest("header")).toBeTruthy();
  expect(champ.value).toBe("plan");
  // La validation au clavier ne dépend pas du délai de la saisie.
  champ.value = "  plans  ";
  fireEvent.keyDown(champ, { key: "ArrowLeft" });
  await Promise.resolve();
  expect(recherches).toHaveLength(2);
  fireEvent.keyDown(champ, { key: "Enter" });
  await waitFor(() =>
    expect(recherches[2]?.searchParams.get("requete")).toBe("plans"),
  );
  expect(recherches[2].searchParams.get("sans")).toBe("bois métal");
  fireEvent.input(champ, { target: { value: "" } });
  await waitFor(() =>
    expect(recherches[3]?.searchParams.get("requete")).toBe(""),
  );
  expect(recherches[3].searchParams.get("expression")).toBe("de montage");
  fireEvent.click(bouton);
  fireEvent.click(bouton);
  await waitFor(() =>
    expect(bouton.getAttribute("aria-expanded")).toBe("false"),
  );
});

it("effacer le dernier mot garde les contrôles sans réutiliser une ancienne requête", async () => {
  const { view, recherches } = ouvrir(
    (url) => page(url, [resultat("bleu")]),
    "/recherche?requete=ancien&perimetre=flux",
  );
  await view.findByRole("button", { name: /Lettre bleu/ });
  const champ = view.getByRole("searchbox") as HTMLInputElement;
  fireEvent.input(champ, { target: { value: "" } });
  fireEvent.keyDown(champ, { key: "Enter" });
  await view.findByText("Saisissez un mot à chercher.");
  expect(view.queryByRole("button", { name: /Lettre bleu/ })).toBeNull();
  expect(view.getByRole("searchbox")).toBe(champ);
  expect(champ.value).toBe("");
  expect(recherches).toHaveLength(1);
  const envoyer = () =>
    fireEvent.click(
      view.getByRole("button", { name: "Appliquer les critères" }),
    );
  envoyer();
  await waitFor(() =>
    expect(view.getByRole("alert").textContent).toBe(
      "Saisissez un mot à chercher.",
    ),
  );
  expect(recherches).toHaveLength(1);
  fireEvent.input(view.getByLabelText("Objet"), { target: { value: "bleu" } });
  envoyer();
  await view.findByRole("button", { name: /Lettre bleu/ });
  expect(recherches[1].searchParams.get("requete")).toBe("");
  expect(recherches[1].searchParams.get("objet")).toBe("bleu");
  expect(recherches[1].searchParams.get("perimetre")).toBe("flux");
  expect(view.queryByText("Saisissez un mot à chercher.")).toBeNull();
});

it("une seule borne suffit à déplier la période et un expéditeur sans adresse garde son nom", async () => {
  const { view } = ouvrir(
    (url) =>
      page(url, [
        resultat("soleil", { expediteur: { nom: "Zoé", adresse: null } }),
      ]),
    "/recherche?requete=soleil&perimetre=reception&jusqua=2025-01-02",
  );
  const ligne = await view.findByRole("button", { name: /Zoé/ });
  expect(
    ligne
      .closest("li")
      ?.querySelector("[data-teinte]")
      ?.getAttribute("data-teinte"),
  ).toBe("2");
  expect(view.getByLabelText("Reçue jusqu’au").closest("details")?.open).toBe(
    true,
  );
  expect(view.queryByRole("heading", { name: "Correspondants" })).toBeNull();
});

it("coche une plage puis toutes les pages et oublie le lot au changement de recherche", async () => {
  const { view, recherches } = ouvrir((url) => {
    if (url.searchParams.get("selection") === "1")
      return page(url, [], {
        selection: ["a", "bb", "ccc"],
      });
    return page(url, [resultat("a"), resultat("bb", { trouvees: 2 })], {
      curseur_suivant: "c1",
    });
  }, "/recherche?requete=ancien&perimetre=reception");
  const tout = (await view.findByRole("checkbox", {
    name: "Tout sélectionner",
  })) as HTMLInputElement;
  const ligne = view.getByRole("button", { name: /Lettre a/ });
  const premiere = view.getByRole("checkbox", {
    name: "Sélectionner Lettre a",
  }) as HTMLInputElement;
  await waitFor(() => expect(premiere.disabled).toBe(false));
  expect(tout.indeterminate).toBe(false);
  expect(tout.disabled).toBe(false);
  fireEvent.click(ligne, { ctrlKey: true });
  await view.findByText("1 fil sélectionné");
  expect(tout.indeterminate).toBe(true);
  expect(view.queryByRole("button", { name: "Fils affichés" })).toBeNull();
  expect(
    view.getByRole("button", { name: "Répondre plus tard" }),
  ).toBeDefined();
  expect(premiere.checked).toBe(true);
  fireEvent.click(view.getByRole("button", { name: /Lettre bb/ }), {
    shiftKey: true,
  });
  await view.findByText("2 fils sélectionnés");
  fireEvent.click(tout);
  await view.findByText("3 fils sélectionnés");
  expect(tout.checked).toBe(true);
  expect(tout.indeterminate).toBe(false);
  expect(recherches.at(-1)?.searchParams.get("selection")).toBe("1");
  expect(recherches.at(-1)?.searchParams.has("curseur")).toBe(false);
  expect(view.queryByRole("button", { name: /Lettre ccc/ })).toBeNull();
  fireEvent.click(tout);
  await waitFor(() => expect(premiere.checked).toBe(false));
  fireEvent.click(view.getByRole("button", { name: "Fils affichés" }));
  await view.findByText("2 fils sélectionnés");
  const champ = view.getByRole("searchbox");
  fireEvent.input(champ, { target: { value: "nouveau" } });
  fireEvent.keyDown(champ, { key: "Enter" });
  await waitFor(() => expect(location.search).toContain("nouveau"));
  await view.findByRole("button", { name: /Lettre a/ });
  await waitFor(() =>
    expect(
      view.queryByRole("toolbar", { name: "Actions sur la sélection" }),
    ).toBeNull(),
  );
  expect(view.container.querySelector("li input:checked")).toBeNull();
});

it("ne coche aucun résultat si la liste complète manque", async () => {
  const { view } = ouvrir(
    (url) => page(url, [resultat("a")], { curseur_suivant: "suite" }),
    "/recherche?requete=achat&perimetre=tout",
  );
  const tout = (await view.findByRole("checkbox", {
    name: "Tout sélectionner",
  })) as HTMLInputElement;
  fireEvent.click(tout);
  await view.findByText(/La sélection n’a pas pu être vérifiée/);
  expect(tout.checked).toBe(false);
  expect(
    view.queryByRole("button", { name: "Supprimer la sélection" }),
  ).toBeNull();
});

const catalogue = {
  folders: [
    { id: 4, path: "INBOX", role: "inbox", selectable: true },
    { id: 5, path: "Archives", role: "archive", selectable: true },
    { id: 6, path: "Corbeille", role: "trash", selectable: true },
    { id: 8, path: "Études", role: null, selectable: true },
  ],
};

it("propose les actions possibles et déplace depuis tous les dossiers vers la Réception", async () => {
  const retour = reponseRetenue();
  const operation = vi.fn(() => retour.promise);
  const { view } = ouvrir(
    (url) => page(url, [resultat("a")]),
    "/recherche?requete=mot&perimetre=tout",
    { catalogue, operation },
  );
  const bouton = (name: string) => view.getByRole("button", { name });
  const tout = await view.findByRole("checkbox", { name: "Tout sélectionner" });
  fireEvent.click(tout);
  await view.findByText("1 fil sélectionné");
  expect(view.queryByRole("button", { name: "Fils affichés" })).toBeNull();
  expect(view.queryByRole("button", { name: "Répondre plus tard" })).toBeNull();
  expect(bouton("Supprimer la sélection")).toBeDefined();
  expect(view.queryByRole("button", { name: /Archiver/ })).toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
  const deplacer = bouton("Déplacer");
  deplacer.focus();
  const focus = vi.spyOn(deplacer, "focus");
  fireEvent.click(deplacer);
  const boite = await view.findByRole("dialog");
  expect(within(boite).queryByRole("button", { name: "Archives" })).toBeNull();
  fireEvent.click(within(boite).getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(operation).not.toHaveBeenCalled();
  fireEvent.click(bouton("Déplacer"));
  fireEvent.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Réception",
    }),
  );
  await view.findByText("Action en cours…");
  expect(view.queryByRole("dialog")).toBeNull();
  expect(operation).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "deplacer",
      vue: "recherche",
      destination: 4,
      cibles: ["a"],
    }),
    3,
  );
  retour.resolve(
    Response.json({
      id: "test",
      etat: "refusee",
      resultats: [{ id: "a", etat: "refuse" }],
    }),
  );
  await view.findByText("Les fils non traités restent sélectionnés.");
  expect(
    (
      view.getByRole("checkbox", {
        name: "Sélectionner Lettre a",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  fireEvent.click(bouton("Fermer la sélection"));
  await waitFor(() =>
    expect(
      view.queryByText("Les fils non traités restent sélectionnés."),
    ).toBeNull(),
  );
});

it.each([
  ["dossier%2F5", "Archiver la sélection"],
  ["dossier%2F6", "Supprimer la sélection"],
  ["reception&tri=1", "Répondre plus tard"],
])("adapte les commandes de sélection à %s", async (perimetre, absent) => {
  const { view } = ouvrir(
    (url) => page(url, [resultat("a")]),
    `/recherche?requete=mot&perimetre=${perimetre}`,
    { catalogue },
  );
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Tout sélectionner" }),
  );
  await view.findByText("1 fil sélectionné");
  expect(view.queryByRole("button", { name: absent })).toBeNull();
});

it("bloque les contrôles pendant la sélection et en l’absence de résultats", async () => {
  const retour = reponseRetenue();
  const { view, recherches } = ouvrir(
    (url) =>
      url.searchParams.has("selection")
        ? retour.promise
        : page(url, [resultat("a")], { curseur_suivant: "page2" }),
    "/recherche?requete=mot&perimetre=reception",
  );
  const tout = (await view.findByRole("checkbox", {
    name: "Tout sélectionner",
  })) as HTMLInputElement;
  fireEvent.click(tout);
  await view.findByText("Sélection en cours…");
  expect(tout.disabled).toBe(true);
  expect(
    (
      view.getByRole("button", {
        name: "Plus de résultats",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(view.queryByRole("button", { name: "Fils affichés" })).toBeNull();
  retour.resolve(
    page(recherches[recherches.length - 1], [], { selection: ["a", "b"] }),
  );
  await view.findByText("2 fils sélectionnés");
  expect(tout.disabled).toBe(false);
});

it("ne présente pas de cases sur une recherche vide", async () => {
  const { view } = ouvrir(
    (url) => page(url, []),
    "/recherche?requete=mot&perimetre=reception",
  );
  await view.findByText(/^Aucun résultat dans/);
  expect(
    view.queryByRole("checkbox", { name: "Tout sélectionner" }),
  ).toBeNull();
});

const cheminReuni = "/recherche?requete=noa&perimetre=reception";
function memesFils(url: URL, compte: number) {
  return page(url, [resultat("commun", { objet: `Courrier ${compte}` })], {
    compte,
  });
}

it("la loupe et la recherche récente gardent la portée des boîtes et les libellés de leurs résultats", async () => {
  const { view } = ouvrir(memesFils, cheminReuni, { plusieurs: true });
  await view.findByText("Courrier 5");
  const { champ } = await loupe(view);
  fireEvent.input(champ, { target: { value: "noa" } });
  const entete = within(champ.closest("header") as HTMLElement);
  await entete.findByText("Atelier");
  expect(entete.getByText("Maison")).toBeTruthy();
  fireEvent.keyDown(champ, { key: "Enter" });
  await view.findByText("Courrier 3");
  const avatar = () => view.getByRole("button", { name: /^Boîtes · / });
  expect(avatar().getAttribute("aria-label")).toBe(
    "Boîtes · Toutes les boîtes",
  );
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Tout sélectionner" }),
  );
  await view.findByText("2 fils sélectionnés");
  fireEvent.click(avatar());
  fireEvent.click(
    await view.findByRole("button", { name: "noa@recette.test" }),
  );
  await waitFor(() => expect(view.queryByText("Courrier 5")).toBeNull());
  await view.findByText("Courrier 3");
  expect(view.queryByText("2 fils sélectionnés")).toBeNull();
  const bis = await loupe(view);
  fireEvent.click(
    within(bis.champ.closest("header") as HTMLElement).getByRole("button", {
      name: "noa",
    }),
  );
  await view.findByText("Courrier 3");
  expect(view.queryByText("Courrier 5")).toBeNull();
  fireEvent.click(avatar());
  fireEvent.click(
    await view.findByRole("button", { name: "Toutes les boîtes" }),
  );
  await view.findByText("Courrier 5");
  fireEvent.click(view.getByText("Courrier 3"));
  await waitFor(() =>
    expect(location.pathname).toBe("/fil/commun/message/8-1-6"),
  );
});

it("répartit les fils dans leur boîte et ne propose à nouveau que les refus", async () => {
  const expeditions: Array<[number, string, string, string[]]> = [];
  const traites = new Set<number>();
  const { view } = ouvrir(
    (url, compte) =>
      traites.has(compte) ? page(url, [], { compte }) : memesFils(url, compte),
    `${cheminReuni}&tri=1`,
    {
      plusieurs: true,
      catalogue,
      operation: ({ cibles, type, vue }, compte) => {
        expeditions.push([compte, type, vue, cibles]);
        const confirme = compte === 5 || expeditions.length > 2;
        if (confirme) traites.add(compte);
        return Response.json({
          etat: "confirmee",
          resultats: cibles.map((id) => ({
            id,
            etat: confirme ? "confirme" : "refuse",
          })),
        });
      },
    },
  );
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Tout sélectionner" }),
  );
  await view.findByText("2 fils sélectionnés");
  expect(view.queryByRole("button", { name: "Déplacer" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Supprimer la sélection" }));
  await view.findByText("Les fils non traités restent sélectionnés.");
  expect(expeditions).toEqual([
    [3, "corbeille", "recherche_tri", ["commun"]],
    [5, "corbeille", "recherche_tri", ["commun"]],
  ]);
  await view.findByText("1 fil mis dans la Corbeille");
  expect(view.queryByText("Courrier 5")).toBeNull();
  await view.findByText("1 fil sélectionné");
  fireEvent.click(view.getByRole("button", { name: "Supprimer la sélection" }));
  await view.findByText(/^Aucun résultat dans/);
  expect(expeditions.at(-1)).toEqual([
    3,
    "corbeille",
    "recherche_tri",
    ["commun"],
  ]);
});

it.each([3, 5])(
  "le déplacement du fil prend les dossiers de la boîte %s",
  async (compte) => {
    const operation = vi.fn(() =>
      Response.json({
        etat: "confirmee",
        resultats: [{ id: "commun", etat: "confirme" }],
      }),
    );
    const { view } = ouvrir(memesFils, cheminReuni, {
      plusieurs: true,
      catalogue,
      operation,
      autreCatalogue: () =>
        Response.json({
          folders: [
            { id: 42, path: "Comptabilité", role: null, selectable: true },
          ],
        }),
    });
    fireEvent.click(
      await view.findByRole("checkbox", {
        name: `Sélectionner Courrier ${compte}`,
      }),
    );
    const deplacer = await view.findByRole("button", { name: "Déplacer" });
    const requetes = vi.spyOn(globalThis, "fetch");
    fireEvent.click(deplacer);
    const dialogue = within(await view.findByRole("dialog"));
    // Le catalogue actif est déjà chargé, seul celui de l’autre boîte requiert une lecture.
    const appels = requetes.mock.calls.filter(
      ([url]) => url === "/api/v1/folders",
    );
    expect(appels).toHaveLength(compte === 5 ? 1 : 0);
    fireEvent.click(
      dialogue.getByRole("button", {
        name: compte === 5 ? "Comptabilité" : "Études",
      }),
    );
    await waitFor(() =>
      expect(operation).toHaveBeenCalledWith(
        expect.objectContaining({
          vue: "recherche",
          cibles: ["commun"],
          type: "deplacer",
          destination: compte === 5 ? 42 : 8,
        }),
        compte,
      ),
    );
  },
);

it("signale le dossier indisponible de l’autre boîte et permet de réessayer", async () => {
  const reponses = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(catalogue));
  const { view } = ouvrir(memesFils, cheminReuni, {
    plusieurs: true,
    autreCatalogue: reponses,
  });
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Sélectionner Courrier 5" }),
  );
  const deplacer = await view.findByRole("button", { name: "Déplacer" });
  fireEvent.click(deplacer);
  await view.findByText("Cette boîte est indisponible. Réessayez.");
  fireEvent.click(deplacer);
  await view.findByRole("dialog");
  expect(view.queryByRole("alert")).toBeNull();
});

it.each([true, false])(
  "ignore la réponse de l’autre boîte si la sélection a changé (succès %s)",
  async (ok) => {
    const reponse = reponseRetenue();
    const lire = vi.fn(() => reponse.promise);
    const { view } = ouvrir(memesFils, cheminReuni, {
      plusieurs: true,
      autreCatalogue: lire,
    });
    fireEvent.click(
      await view.findByRole("checkbox", { name: "Sélectionner Courrier 5" }),
    );
    fireEvent.click(await view.findByRole("button", { name: "Déplacer" }));
    await waitFor(() => expect(lire).toHaveBeenCalledWith(5));
    fireEvent.click(
      view.getByRole("checkbox", { name: "Sélectionner Courrier 3" }),
    );
    await view.findByText("2 fils sélectionnés");
    reponse.resolve(
      ok ? Response.json(catalogue) : new Response(null, { status: 503 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.queryByRole("dialog")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  },
);

it("lit les extraits IMAP dans la boîte de chaque résultat, sans emprunter le nom d’un dossier homonyme", async () => {
  vi.stubGlobal("IntersectionObserver", Veille);
  const { view } = ouvrir(
    (url, compte) => page(url, [resultat("a", { distant: true })], { compte }),
    "/recherche?requete=noa&perimetre=tout&en_ligne=1",
    {
      plusieurs: true,
      passage: (_url, init) =>
        Response.json(
          `Noa dans la boîte ${new Headers(init?.headers).get("X-Pli-Compte")}`,
        ),
    },
  );
  await view.findByText("Atelier");
  croiser(view.container, true);
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-resultat="5:a"]')?.textContent,
    ).toContain("Noa dans la boîte 5"),
  );
  const resultatDe = (compte: number) =>
    view.container.querySelector(`[data-resultat="${compte}:a"]`)?.textContent;
  expect(resultatDe(3)).toContain("Noa dans la boîte 3");
  expect(resultatDe(3)).toContain("Études");
  expect(resultatDe(5)).not.toContain("Études");
});

it("un dossier personnel ne recherche jamais dans la boîte voisine", async () => {
  const appels: number[] = [];
  const { view } = ouvrir(
    (url, id) => {
      appels.push(id);
      return memesFils(url, id);
    },
    "/recherche?requete=noa&perimetre=dossier/8",
    { plusieurs: true },
  );
  await view.findByText("Courrier 3");
  expect(appels).toEqual([3]);
  expect(
    view.getByRole("button", { name: "Boîtes · noa@recette.test" }),
  ).toBeTruthy();
});

it("une autre boîte indisponible garde la recherche à l’écran", async () => {
  const { view } = ouvrir(memesFils, cheminReuni, { plusieurs: true });
  const autre = await view.findByText("Courrier 5");
  const lire = vi.spyOn(session, "lireSession").mockRejectedValue(new Error());
  fireEvent.click(autre);
  await view.findByText("Cette boîte est indisponible. Réessayez.");
  expect(lire).toHaveBeenCalledWith(5);
  expect(location.pathname).toBe("/recherche");
});

it.each(["session", "bascule"])(
  "quitter la recherche pendant la %s annule l’ouverture dans l’autre boîte",
  async (etape) => {
    const { view } = ouvrir(memesFils, cheminReuni, { plusieurs: true });
    const autre = await view.findByText("Courrier 5");
    const attente = reponseRetenue<void>();
    const lire = vi
      .spyOn(session, "lireSession")
      .mockImplementation(async () => {
        if (etape === "session") await attente.promise;
        return { account_id: 5, address: "pro@recette.test", expires_at: 300 };
      });
    const basculer = vi
      .spyOn(cache, "basculerAppareil")
      .mockReturnValue(attente.promise.then(() => undefined));
    const empiler = vi.spyOn(history, "pushState");
    fireEvent.click(autre);
    await waitFor(() =>
      expect(etape === "session" ? lire : basculer).toHaveBeenCalledOnce(),
    );
    view.unmount();
    attente.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(basculer).toHaveBeenCalledTimes(etape === "session" ? 0 : 1);
    expect(empiler).not.toHaveBeenCalled();
  },
);

it("une boîte en panne ne donne ni faux résultat vide ni sélection globale partielle", async () => {
  vi.stubGlobal("IntersectionObserver", Veille);
  let visible = false;
  const { view } = ouvrir(
    (url, compte) =>
      page(
        url,
        compte === 3 && visible ? [resultat("a", { distant: true })] : [],
        { compte, en_ligne: compte === 3 ? "complete" : "indisponible" },
      ),
    `${cheminReuni}&en_ligne=1`,
    { plusieurs: true, passage: () => Response.json("Noa dans la lettre") },
  );
  await view.findByText(/La recherche en ligne a échoué/);
  expect(view.queryByText(/Aucun résultat/)).toBeNull();
  visible = true;
  fireEvent.click(view.getByRole("button", { name: "Réessayer en ligne" }));
  const tout = await view.findByRole("checkbox", { name: "Tout sélectionner" });
  expect(tout.hasAttribute("disabled")).toBe(true);
  croiser(view.container, true);
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-resultat="3:a"]')?.textContent,
    ).toContain("Noa dans la lettre"),
  );
});

it("une seconde boîte s’ouvre sur le fil original et garde un retour à la recherche", async () => {
  const { view } = ouvrir(memesFils, cheminReuni, { plusieurs: true });
  const autre = await view.findByText("Courrier 5");
  const basculer = vi
    .spyOn(cache, "basculerAppareil")
    .mockResolvedValue(undefined);
  const empiler = vi.spyOn(history, "pushState").mockImplementation(() => {
    throw new Error();
  });
  fireEvent.click(autre);
  await waitFor(() => expect(basculer).toHaveBeenCalledOnce());
  expect(empiler).toHaveBeenCalledWith(
    { retour: cheminReuni, pliRetourBoite: 5 },
    "",
    "/fil/commun/message/8-1-6?boite=5",
  );
});

it("fermer la sélection pendant la lecture des destinations annule le geste", async () => {
  const retour = reponseRetenue();
  const lecture = vi.fn(() => retour.promise);
  const operation = vi.fn();
  const { view } = ouvrir(memesFils, cheminReuni, {
    plusieurs: true,
    autreCatalogue: lecture,
    operation,
  });
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Sélectionner Courrier 5" }),
  );
  const requetes = vi.spyOn(globalThis, "fetch");
  fireEvent.click(await view.findByRole("button", { name: "Déplacer" }));
  await waitFor(() => expect(lecture).toHaveBeenCalledOnce());
  const signal = requetes.mock.calls.find(
    ([url]) => url === "/api/v1/folders",
  )?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "Fermer la sélection" }));
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Fermer la sélection" }),
    ).toBeNull(),
  );
  expect(signal?.aborted).toBe(true);
  retour.resolve(Response.json(catalogue));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(operation).not.toHaveBeenCalled();
});
