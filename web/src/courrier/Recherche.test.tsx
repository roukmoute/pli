import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import receptionVide from "../../tests/reception-vide.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import type { PageRecherche, Resultat } from "../sync/recherche";

const dossiers = {
  folders: [{ id: 8, path: "Études", role: null, hidden: false }],
};

function resultat(fil: string, plus: Partial<Resultat> = {}): Resultat {
  return {
    fil,
    message: `8-1-${fil.length}`,
    objet: `Lettre ${fil}`,
    expediteur: { nom: "Noa", adresse: "noa@recette.test" },
    extrait: `Extrait ${fil}`,
    date: 1735689600,
    non_lu: false,
    trouvees: 1,
    ...plus,
  };
}

type Repondre = (url: URL) => Promise<Response> | Response;

/** Page de résultats qui répond exactement à la recherche reçue. */
function page(
  url: URL,
  resultats: Resultat[],
  plus: Partial<PageRecherche> = {},
) {
  return Response.json({
    compte: 3,
    requete: url.searchParams.get("requete"),
    perimetre: url.searchParams.get("perimetre"),
    inclure_tri: url.searchParams.get("inclure_tri") === "1",
    resultats,
    curseur_suivant: null,
    couverture: { import_en_cours: false, lettres: 2, textes: 2 },
    ...plus,
  });
}

function ouvrir(chercher: Repondre, chemin = "/") {
  window.history.replaceState(null, "", chemin);
  const recherches: URL[] = [];
  vi.stubGlobal("fetch", async (adresse: RequestInfo | URL) => {
    const url = new URL(String(adresse), "http://pli.test");
    if (url.pathname === "/api/v1/search") {
      recherches.push(url);
      return chercher(url);
    }
    switch (url.pathname) {
      case "/api/v1/session":
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      case "/api/v1/views/reception":
        return Response.json(receptionVide);
      case "/api/v1/folders":
        return Response.json(dossiers);
      case "/api/v1/folders/8/messages":
        return Response.json({ ...receptionVide, vue: undefined, dossier: 8 });
      default:
        return Response.json(
          { code: "absent", message: "Absent." },
          { status: 404 },
        );
    }
  });
  const view = render(() => <App />);
  return { view, recherches };
}

async function loupe(view: ReturnType<typeof render>, perimetre = "Réception") {
  const bouton = await view.findByRole("button", { name: "Rechercher" });
  fireEvent.click(bouton);
  const entete = bouton.closest("header") as HTMLElement;
  const champ = await within(entete).findByRole("searchbox", {
    name: `Rechercher dans ${perimetre}`,
  });
  await waitFor(() => expect(document.activeElement).toBe(champ));
  return { bouton, champ };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it("ouvre la recherche sous la loupe et propose une première liste courte", async () => {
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
  expect(
    view.getByRole("button", { name: "Tous les résultats" }),
  ).toHaveProperty("disabled", true);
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
      "1 janv. 2025",
  );
  expect(premier.dataset.nonLu).toBe("oui");
  expect(second.textContent).toBe(
    "Lu" +
      "Expéditeur inconnu" +
      "Sans objet" +
      "Refusé au tri" +
      "1 janv. 2025",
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
  expect(view.getByRole("note").textContent).toBe(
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
  await waitFor(() => expect((champ as HTMLInputElement).value).toBe("devis"));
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
  fireEvent.click(view.getByRole("button", { name: /Lettre a/ }));
  await waitFor(() => expect(location.pathname).toBe("/fil/a/message/8-1-1"));
  expect(history.state).toMatchObject({
    retour: "/recherche?requete=texte&perimetre=reception",
    origine: "reception",
  });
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
