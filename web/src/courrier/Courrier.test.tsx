import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import expediteur from "../../tests/expediteur-tri.json";
import receptionVide from "../../tests/reception-vide.json";
import App from "../App";
import type { Fil, PageFils } from "../sync";
import { historiqueCourrier } from "./Retour";

// jsdom fournit HTMLDialogElement sans l’ouverture modale native du navigateur.
const prototypeDialogue = HTMLDialogElement.prototype;
const ouvertureNative = Object.getOwnPropertyDescriptor(
  prototypeDialogue,
  "showModal",
);
beforeAll(() => {
  if (!ouvertureNative)
    Object.defineProperty(prototypeDialogue, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
});
afterAll(() => {
  if (!ouvertureNative) Reflect.deleteProperty(prototypeDialogue, "showModal");
});

function fil(id: string, nonLu: boolean): Fil {
  return {
    id,
    objet: `Lettre ${id}`,
    expediteur: { nom: "Noa", adresse: "noa@recette.test" },
    extrait: "Extrait de la lettre",
    date: 1735689600,
    nombre_messages: 2,
    non_lu: nonLu,
    etoile: true,
    piece_jointe: true,
    repondu: true,
    transfere: true,
  };
}

function page(
  liste: { vue: string } | { dossier: number },
  nouveaux: Fil[],
  deja_vus: Fil[],
): PageFils {
  const { vue: _vue, ...base } = receptionVide;
  return {
    ...base,
    ...liste,
    nouveaux,
    deja_vus,
    compteurs: {
      ...base.compteurs,
      reception: nouveaux.length + deja_vus.length,
    },
  };
}

const reception = page(
  { vue: "reception" },
  [fil("neuve", true)],
  [fil("relue", false)],
);
const dossiers = {
  folders: [
    { id: 8, path: "Études", role: null, hidden: false },
    { id: 9, path: "Masqué", role: null, hidden: true },
    { id: 7, path: "Sent", role: "sent", hidden: false },
  ],
};

function ouvrir(
  boite: PageFils = reception,
  lireDossiers = vi.fn(() => Promise.resolve(Response.json(dossiers))),
  annonces: {
    recyclage_a_presenter?: boolean;
    recyclage_recu_le?: number;
  } = {},
) {
  const session = {
    account_id: 3,
    address: "noa@recette.test",
    expires_at: Math.floor(Date.now() / 1000) + 300,
    ...annonces,
  };
  const lireReception = vi.fn(
    (): Promise<Response> => Promise.resolve(Response.json(boite)),
  );
  const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
    switch (url) {
      case "/api/v1/session":
        return Response.json(session);
      case "/api/v1/views/reception":
        return lireReception();
      case "/api/v1/changes?depuis=2&compte=3":
        return Response.json({ ...boite, depuis: 2, vues: {}, totaux: {} });
      case "/api/v1/folders":
        return lireDossiers();
      case "/api/v1/views/flux":
        return Response.json(page({ vue: "flux" }, [], []));
      case "/api/v1/training":
        return Response.json({ terminee: false });
      case "/api/v1/recycling/presentation":
        return new Response(null, { status: 204 });
      case "/api/v1/views/justificatifs":
        return Response.json(page({ vue: "justificatifs" }, [], []));
      case "/api/v1/folders/8/messages":
        return Response.json(page({ dossier: 8 }, [fil("atelier", true)], []));
      case "/api/v1/screener?details=true":
      case "/api/v1/screener/historique?details=true":
        return Response.json({
          compte: 3,
          revision: 2,
          expediteurs: [],
          suite: null,
        });
      default:
        throw new Error(`Route inattendue ${url}`);
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    view: render(() => <App />),
    lireReception,
    lireDossiers,
    fetchMock,
  };
}

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

it("affiche les piles sous les fils de Réception et les retire dans un dossier", async () => {
  const { view } = ouvrir({
    ...reception,
    piles: { repondre_plus_tard: 2, de_cote: 1 },
    reponses: {
      total: 2,
      fils: reception.nouveaux.map((f) => ({ ...f, compte: 1 })),
    },
  });
  const derniere = await view.findByRole("button", { name: /Lettre relue/ });
  const piles = view.getByRole("region", { name: "Piles de fils" });
  expect(
    [...piles.querySelectorAll("summary")].map((resume) => resume.textContent),
  ).toEqual(["De côté 1"]);
  expect(
    view
      .getByRole("button", { name: "Répondre plus tard 2" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(
    derniere.compareDocumentPosition(piles) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Études" }));
  await view.findByRole("button", { name: /Lettre atelier/ });
  expect(view.queryByRole("region", { name: "Piles de fils" })).toBeNull();
});

it.each([
  "afficher",
  "quitter avant la peinture",
  "quitter après la peinture",
  "masquer l’onglet",
])(
  "respecte le premier affichage de la liste en cache pour %s",
  async (action) => {
    const source = Object.assign(new EventTarget(), { close: vi.fn() });
    vi.stubGlobal(
      "EventSource",
      new Proxy(Object, { construct: () => source }),
    );
    vi.stubGlobal(
      "BroadcastChannel",
      new Proxy(Object, {
        construct: () => ({ postMessage: vi.fn(), close: vi.fn() }),
      }),
    );
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_: string, __: unknown, ecouter: () => Promise<void>) =>
          ecouter(),
      },
    });
    const { view, lireReception, fetchMock } = ouvrir();
    const changements = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/changes?"));
    await view.findByRole("button", { name: /Lettre neuve/ });
    await waitFor(() => expect(changements()).toHaveLength(1));
    expect(lireReception).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole("button", { name: "Menu" }));
    fireEvent.click(await view.findByRole("link", { name: "Flux" }));
    await view.findByRole("heading", { name: "Flux" });

    const frames = new Map<number, FrameRequestCallback>();
    let numero = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++numero, callback);
      return numero;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    function rendre() {
      const [id, callback] = [...frames][0];
      frames.delete(id);
      callback(16 * id);
    }

    fireEvent.click(view.getByRole("button", { name: "Menu" }));
    fireEvent.click(await view.findByRole("link", { name: "Réception" }));
    await view.findByRole("button", { name: /Lettre neuve/ });
    expect(lireReception).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);
    // L’écho d’une lecture peut arriver pendant le retour depuis un fil.
    source.dispatchEvent(
      new MessageEvent("revision", {
        data: JSON.stringify({ compte: 3, revision: 3 }),
      }),
    );
    await new Promise((suite) => setTimeout(suite, 0));
    expect(changements()).toHaveLength(1);
    if (action !== "quitter avant la peinture") {
      rendre();
      await Promise.resolve();
      expect(lireReception).toHaveBeenCalledTimes(1);
      expect(changements()).toHaveLength(1);
      expect(frames.size).toBe(1);
    }
    if (action === "afficher") {
      rendre();
      expect(lireReception).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(changements()).toHaveLength(2));
    }
    if (action === "masquer l’onglet") {
      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => expect(changements()).toHaveLength(2));
      expect(lireReception).toHaveBeenCalledTimes(1);
    }
    view.unmount();
    await new Promise((suite) => setTimeout(suite, 0));
    expect(changements()).toHaveLength(action.startsWith("quitter") ? 1 : 2);
    expect(frames.size).toBe(0);
  },
);

it("restaure la section, la position et la ligne pendant qu’une actualisation attend le réseau", async () => {
  window.history.replaceState(null, "", "/reception");
  const { view, lireReception, fetchMock } = ouvrir();
  const nouvelle = await view.findByRole("button", { name: /Lettre neuve/ });
  expect(nouvelle.getAttribute("data-fil")).toBe("neuve");
  expect(within(nouvelle).getByText("Non lu")).toBeTruthy();
  expect(
    within(nouvelle.parentElement as HTMLElement)
      .getByRole("button", { name: "Étoile" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  for (const nom of ["Pièce jointe", "Répondu", "Transféré"]) {
    expect(within(nouvelle).getByLabelText(nom)).toBeTruthy();
  }
  expect(nouvelle.querySelector("time")?.dateTime).toBe(
    "2025-01-01T00:00:00.000Z",
  );
  expect(within(nouvelle).getByText("Noa")).toBeTruthy();
  const ligne = await view.findByRole("button", { name: /Lettre relue/ });
  expect(within(ligne).getByText("Lu")).toBeTruthy();
  expect(ligne.closest("section")?.dataset.section).toBe("deja_vus");
  ligne.focus();
  const liste = view.getByRole("main");
  liste.scrollTop = 164;
  fireEvent.scroll(liste);
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  const menu = await view.findByRole("dialog");
  const champ = within(menu).getByRole("searchbox");
  expect(document.activeElement).toBe(champ);
  await within(menu).findByRole("link", { name: "Études" });
  expect(within(menu).queryByText("Masqué")).toBeNull();
  fireEvent.input(champ, { target: { value: "etudes" } });
  await waitFor(() =>
    expect(within(menu).queryByRole("link", { name: "Réception" })).toBeNull(),
  );
  fireEvent.click(within(menu).getByRole("link", { name: "Études" }));
  const atelier = await view.findByRole("button", { name: /Lettre atelier/ });
  expect(within(atelier).getByText("Non lu")).toBeTruthy();
  expect(view.queryByText("Nouveaux expéditeurs")).toBeNull();
  expect(location.pathname).toBe("/dossier/8");
  expect(view.getByRole("heading", { name: "Études" })).toBeTruthy();
  let repondre!: (valeur: Response) => void;
  lireReception.mockImplementationOnce(
    () =>
      new Promise((r) => {
        repondre = r;
      }),
  );
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Réception" }));
  const retrouvee = await view.findByRole("button", { name: /Lettre relue/ });
  expect(location.pathname).toBe("/reception");
  expect(document.activeElement).toBe(retrouvee);
  expect(retrouvee.closest("section")?.dataset.section).toBe("deja_vus");
  expect(view.getByRole("main").scrollTop).toBe(164);
  const largeur = window.innerWidth;
  vi.stubGlobal("innerWidth", 390);
  window.dispatchEvent(new Event("resize"));
  expect(document.activeElement).toBe(retrouvee);
  expect(view.getByRole("main").scrollTop).toBe(164);
  vi.stubGlobal("innerWidth", largeur);
  await waitFor(() => expect(lireReception).toHaveBeenCalledTimes(2));
  repondre(Response.json({ ...boiteActualisee(), revision: 3 }));
  const arrivee = await view.findByRole("button", { name: /Lettre arrivée/ });
  expect(within(arrivee).getByText("Non lu")).toBeTruthy();
  expect(document.activeElement).toBe(retrouvee);
  expect(
    fetchMock.mock.calls.some(([url]) => url === "/api/v1/folders/8/messages"),
  ).toBe(true);
});

function boiteActualisee() {
  return {
    ...reception,
    nouveaux: [fil("arrivée", true), ...reception.nouveaux],
  };
}

it("garde le compteur du tri en réception vide et rend le focus au menu", async () => {
  const { view } = ouvrir(page({ vue: "reception" }, [], []));
  await view.findByRole("button", { name: /Nouveaux expéditeurs 4/ });
  const [nouveaux, vus] = view.getAllByRole("region");
  within(nouveaux).getByRole("heading", { name: "Nouveaux" });
  within(nouveaux).getByText("Aucun nouveau fil.");
  within(vus).getByRole("heading", { name: "Déjà vus" });
  within(vus).getByText("Aucun fil déjà vu.");
  fireEvent.keyDown(window, { key: "h" });
  const menu = await view.findByRole("dialog", { name: "Menu" });
  expect(within(menu).getAllByRole("link").length).toBeGreaterThan(0);
  for (const label of [
    "Réception",
    "Flux",
    "Justificatifs",
    "Répondre plus tard",
    "De côté",
    "Tous les fichiers",
    "Mes fichiers",
    "Brouillons",
    "Envoyés",
    "Archives",
    "Indésirables",
    "Corbeille",
  ]) {
    expect(
      within(menu).getByLabelText(label, { selector: "a,button" }),
    ).toBeTruthy();
  }
  const champ = within(menu).getByRole("searchbox");
  fireEvent.input(champ, { target: { value: "aucun ici" } });
  expect(
    await within(menu).findByText("Aucune destination ne correspond."),
  ).toBeTruthy();
  fireEvent.keyDown(champ, { key: "h" });
  expect(view.queryByRole("dialog")).toBe(menu);
  fireEvent.keyDown(champ, { key: "Escape" });
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Menu" }),
  );
  expect(view.getByRole("img", { name: "Pli" }).closest("button")).toBe(
    document.activeElement,
  );
  for (const svg of view.container.querySelectorAll("svg"))
    expect(svg.getAttribute("aria-label")).toBeTruthy();
});

it("ouvre l’aide depuis le clavier à côté du logo", async () => {
  const { view } = ouvrir();
  const clavier = await view.findByRole("button", {
    name: "Raccourcis clavier",
  });
  fireEvent.click(clavier);
  await view.findByRole("dialog", { name: "Raccourcis clavier" });
});

it("trouve les fichiers dans le menu en français ou en anglais, même avec la rubrique fermée", async () => {
  const { view } = ouvrir();
  fireEvent.click(await view.findByRole("button", { name: "Menu" }));
  const menu = within(await view.findByRole("dialog"));
  const champ = menu.getByRole("searchbox");
  const tous = "Tous les fichiers";
  const miens = "Mes fichiers";
  const rubrique = menu.getByRole("link", { name: tous }).closest("details");
  expect(rubrique?.open).toBe(true);
  expect(menu.getByRole("link", { name: miens }).closest("details")).toBe(
    rubrique,
  );
  if (rubrique) rubrique.open = false;
  for (const [mot, nom, chemin] of [
    ["extraits", "Clips", "/clips"],
    ["all files", tous, "/fichiers"],
    ["PDF", tous, "/fichiers"],
    ["pieces jointes", tous, "/fichiers"],
    ["my files", miens, "/fichiers/mes-fichiers"],
    ["mes fichiers", miens, "/fichiers/mes-fichiers"],
  ]) {
    fireEvent.input(champ, { target: { value: mot } });
    const lien = await menu.findByRole("link", { name: nom });
    expect(lien.getAttribute("href")).toBe(chemin);
    expect(menu.getAllByRole("link")).toHaveLength(1);
  }
  fireEvent.keyDown(champ, { key: "Enter" });
  await waitFor(() => expect(location.pathname).toBe("/fichiers/mes-fichiers"));
  expect(view.queryByRole("dialog")).toBeNull();
});

it("ouvre la recherche par S ou /, l’aide par ? et la rédaction par W ou C, hors des champs de saisie", async () => {
  const { view } = ouvrir();
  const loupe = await view.findByRole("button", { name: "Rechercher" });
  expect(loupe.getAttribute("aria-keyshortcuts")).toBe("S /");
  await view.findByRole("button", { name: /Lettre relue/ });
  for (const key of ["s", "/"]) {
    expect(fireEvent.keyDown(window, { key })).toBe(false);
    const champ = await view.findByRole("searchbox");
    await waitFor(() => expect(document.activeElement).toBe(champ));
    // Dans le champ, chaque lettre reste du texte.
    for (const lettre of ["s", "r", "c", "h", "?", "j"])
      expect(fireEvent.keyDown(champ, { key: lettre })).toBe(true);
    expect(view.queryByRole("dialog")).toBeNull();
    // Panneau ouvert, S ramène le focus dans le champ.
    loupe.focus();
    expect(fireEvent.keyDown(loupe, { key: "s" })).toBe(false);
    expect(document.activeElement).toBe(champ);
    // Échap ferme le panneau depuis l’un de ses boutons et rend le focus à la loupe.
    const effacer = view.getByRole("button", { name: "Effacer la recherche" });
    effacer.focus();
    expect(fireEvent.keyDown(effacer, { key: "Escape" })).toBe(false);
    await waitFor(() => expect(view.queryByRole("searchbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(loupe));
  }
  expect(fireEvent.keyDown(window, { key: "?", shiftKey: true })).toBe(false);
  const aide = await view.findByRole("dialog", { name: "Raccourcis clavier" });
  within(aide).getByRole("heading", { name: "Dans une liste" });
  // Sous l’aide, les autres raccourcis se taisent.
  expect(fireEvent.keyDown(aide, { key: "c" })).toBe(true);
  fireEvent(aide, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(location.pathname).toBe("/");
  for (const key of ["w", "c"]) {
    window.history.replaceState(null, "", "/reception");
    expect(fireEvent.keyDown(document.body, { key })).toBe(false);
    await view.findByRole("heading", { name: "Écrire" });
    expect(location.pathname).toBe("/ecrire");
  }
});

it("parcourt les lignes par J, K et les flèches, et coche la ligne au focus par X", async () => {
  const { view } = ouvrir();
  await view.findByRole("button", { name: /Lettre relue/ });
  const lignes = Array.from(
    view.container.querySelectorAll<HTMLElement>("main [data-fil]"),
  );
  expect(lignes.length).toBeGreaterThan(1);
  expect(fireEvent.keyDown(document.body, { key: "j" })).toBe(false);
  expect(document.activeElement).toBe(lignes[0]);
  expect(fireEvent.keyDown(lignes[0], { key: "ArrowDown" })).toBe(false);
  expect(document.activeElement).toBe(lignes[1]);
  fireEvent.keyDown(lignes[1], { key: "k" });
  expect(document.activeElement).toBe(lignes[0]);
  const coche = lignes[0]
    .closest("li")
    ?.querySelector<HTMLInputElement>("input[type=checkbox]");
  expect(fireEvent.keyDown(lignes[0], { key: "x" })).toBe(false);
  await waitFor(() => expect(coche?.checked).toBe(true));
  // Depuis sa case, X la décoche ; le focus reste sur la ligne.
  coche?.focus();
  fireEvent.keyDown(coche as HTMLInputElement, { key: "x" });
  await waitFor(() => expect(coche?.checked).toBe(false));
  expect(document.activeElement).toBe(coche);
});

it("ouvre les vues logiques et la route Écrire depuis les commandes de navigation", async () => {
  const { view } = ouvrir();
  for (const titre of ["Flux", "Justificatifs", "Réception"]) {
    fireEvent.click(await view.findByRole("button", { name: "Menu" }));
    fireEvent.click(await view.findByRole("link", { name: titre }));
    await view.findByRole("heading", { name: titre, level: 1 });
  }
  fireEvent.click(view.getByRole("link", { name: "Écrire" }));
  await view.findByRole("heading", { name: "Écrire" });
  expect(location.pathname).toBe("/ecrire");
});

it("regroupe les mesures de défilement par image et annule la mesure quand la vue se ferme", async () => {
  const { view } = ouvrir();
  await view.findByRole("button", { name: /Lettre relue/ });
  const programmer = vi
    .fn<(mesurer: FrameRequestCallback) => number>()
    .mockReturnValue(41);
  const annuler = vi.fn();
  vi.stubGlobal("requestAnimationFrame", programmer);
  vi.stubGlobal("cancelAnimationFrame", annuler);
  const zone = view.getByRole("main");
  fireEvent.scroll(zone);
  fireEvent.scroll(zone);
  expect(programmer).toHaveBeenCalledTimes(1);
  programmer.mock.calls[0][0](16);
  programmer.mockReturnValue(42);
  fireEvent.scroll(zone);
  expect(programmer).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(annuler).toHaveBeenCalledWith(42);
});

it("indique la vue active et ouvre les six destinations numérotées après H", async () => {
  const { view } = ouvrir();
  await view.findByRole("button", { name: "Menu" });
  fireEvent.keyDown(window, { key: "h" });
  const dialogue = await view.findByRole("dialog", { name: "Menu" });
  const menu = within(dialogue);
  expect(menu.getByRole("link", { current: "page" }).getAttribute("href")).toBe(
    "/reception",
  );
  expect(
    Array.from(dialogue.querySelectorAll("a[aria-keyshortcuts]"), (a) => [
      a.getAttribute("aria-keyshortcuts"),
      a.getAttribute("href"),
    ]),
  ).toEqual([
    ["1", "/reception"],
    ["2", "/flux"],
    ["3", "/justificatifs"],
    ["4", "/repondre-plus-tard"],
    ["5", "/de-cote"],
    ["6", "/remontees"],
  ]);
  const champ = menu.getByRole("searchbox");
  for (const option of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { isComposing: true },
  ]) {
    expect(fireEvent.keyDown(champ, { key: "2", ...option })).toBe(true);
  }
  expect(fireEvent.keyDown(champ, { key: "7" })).toBe(true);
  expect(fireEvent.keyDown(champ, { key: "2", shiftKey: true })).toBe(false);
  await view.findByRole("heading", { name: "Flux", level: 1 });
  expect(view.queryByRole("dialog")).toBeNull();
  fireEvent.keyDown(window, { key: "h" });
  const suivant = within(await view.findByRole("dialog"));
  expect(
    suivant.getByRole("link", { current: "page" }).getAttribute("href"),
  ).toBe("/flux");
});

it("filtre même les rubriques fermées et ouvre le résultat avec Entrée dans le champ", async () => {
  const { view } = ouvrir();
  fireEvent.click(await view.findByRole("button", { name: "Menu" }));
  const menu = within(await view.findByRole("dialog"));
  const etudes = await menu.findByRole("link", { name: "Études" });
  const groupe = etudes.closest("details");
  const liste = groupe?.parentElement?.parentElement;
  if (!groupe || !liste) throw new Error("Rubrique des dossiers absente");
  groupe.open = false;
  liste.scrollTop = 320;
  const champ = menu.getByRole("searchbox");
  fireEvent.pointerDown(champ);
  await waitFor(() =>
    expect(
      menu
        .getByRole("link", { name: "Flux" })
        .hasAttribute("aria-keyshortcuts"),
    ).toBe(false),
  );
  expect(fireEvent.keyDown(champ, { key: "2" })).toBe(true);
  for (const value of ["2026", "archives"]) {
    fireEvent.input(champ, { target: { value } });
    await waitFor(() => expect(menu.queryByRole("link")).toBeNull());
    expect(fireEvent.keyDown(champ, { key: "Enter" })).toBe(true);
  }
  expect(liste.scrollTop).toBe(0);
  fireEvent.input(champ, { target: { value: "ETUde" } });
  const resultat = await menu.findByRole("link", { name: "Études" });
  expect(groupe.contains(resultat)).toBe(false);
  expect(fireEvent.keyDown(champ, { key: "3" })).toBe(true);
  expect(fireEvent.keyDown(resultat, { key: "Enter" })).toBe(true);
  expect(fireEvent.keyDown(champ, { key: "Enter" })).toBe(false);
  await view.findByRole("heading", { name: "Études", level: 1 });
  expect(location.pathname).toBe("/dossier/8");
});

it("affiche le message de filtre vide uniquement quand aucun raccourci ni dossier ne correspond", async () => {
  const { view } = ouvrir();
  fireEvent.click(await view.findByRole("button", { name: "Menu" }));
  const menu = await view.findByRole("dialog");
  const personnel = await within(menu).findByRole("link", { name: "Études" });
  expect(personnel.getAttribute("href")).toBe("/dossier/8");
  expect(
    within(menu).getByRole("link", { name: "Envoyés" }).getAttribute("href"),
  ).toBe("/dossier/7");
  // Sans dossier d’archives annoncé, l’entrée attend. La rédaction, elle, ne dépend d’aucun dossier.
  expect(
    within(menu)
      .getByRole("button", { name: "Archives" })
      .hasAttribute("disabled"),
  ).toBe(true);
  for (const [nom, lien] of [
    ["Écrire", "/ecrire"],
    ["Brouillons", "/brouillons"],
  ])
    expect(
      within(menu).getByRole("link", { name: nom }).getAttribute("href"),
    ).toBe(lien);
  const champ = within(menu).getByRole("searchbox");
  for (const [saisie, destination] of [
    ["envoy", "Envoyés"],
    ["justi", "Justificatifs"],
    ["études", "Études"],
  ]) {
    fireEvent.input(champ, { target: { value: saisie } });
    await within(menu).findByRole("link", { name: destination });
    expect(
      within(menu).queryByText("Aucune destination ne correspond."),
    ).toBeNull();
  }
});

it("affiche l’adresse en l’absence de nom et les libellés de remplacement d’un fil incomplet", async () => {
  const adresse = {
    ...fil("adresse", true),
    expediteur: { nom: "", adresse: "courrier@recette.test" },
  };
  const inconnu = {
    ...fil("inconnu", false),
    objet: "",
    expediteur: { nom: null, adresse: null },
  };
  const { view } = ouvrir(page({ vue: "reception" }, [adresse], [inconnu]));
  const nouveau = await view.findByRole("button", { name: /Lettre adresse/ });
  within(nouveau).getByText("courrier@recette.test");
  const ancien = view.getByRole("button", { name: /Sans objet/ });
  within(ancien).getByText("Expéditeur inconnu");
});

it("respecte les raccourcis du navigateur et restaure le focus après chacune des fermetures du menu", async () => {
  const { view } = ouvrir();
  const bouton = await view.findByRole("button", { name: "Menu" });
  const focus = vi.spyOn(bouton, "focus");
  for (const option of [
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { isComposing: true },
  ]) {
    expect(fireEvent.keyDown(window, { key: "h", ...option })).toBe(true);
    expect(view.queryByRole("dialog")).toBeNull();
  }
  for (const fermeture of ["bouton", "annulation", "raccourci", "fond"]) {
    fireEvent.keyDown(window, { key: "H" });
    const menu = await view.findByRole("dialog");
    const fermer = within(menu).getByRole("button", { name: "Fermer le menu" });
    fireEvent.keyDown(fermer, { key: "ArrowDown" });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(view.getByRole("dialog")).toBe(menu);
    if (fermeture === "bouton") fireEvent.click(fermer);
    if (fermeture === "annulation")
      fireEvent(menu, new Event("cancel", { cancelable: true }));
    if (fermeture === "raccourci") fireEvent.keyDown(fermer, { key: "h" });
    if (fermeture === "fond") {
      // Un toucher dans le panneau le laisse ouvert ; sur le fond, hors du cadre, il le ferme.
      fireEvent.click(menu, { clientX: 0, clientY: 0 });
      fireEvent.click(within(menu).getByRole("searchbox"));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(view.getByRole("dialog")).toBe(menu);
      fireEvent.click(menu, { clientX: 5, clientY: 5 });
    }
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockClear();
  }
});

it("laisse le navigateur gérer les clics modifiés et garde le défilement de la fenêtre pendant une navigation", async () => {
  const { view } = ouvrir();
  const bouton = await view.findByRole("button", { name: "Menu" });
  fireEvent.click(bouton);
  const flux = await view.findByRole("link", { name: "Flux" });
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const focus = vi.spyOn(bouton, "focus");
  const clicTraite = vi.fn();
  for (const option of [
    { button: 1 },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { shiftKey: true },
  ]) {
    window.addEventListener(
      "click",
      (e) => {
        clicTraite(e.defaultPrevented);
        e.preventDefault();
      },
      { once: true },
    );
    fireEvent.click(flux, option);
    expect(clicTraite).toHaveBeenLastCalledWith(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(view.getByRole("dialog")).toBeTruthy();
    expect(location.pathname).toBe("/");
  }
  fireEvent.click(flux);
  await view.findByRole("heading", { name: "Flux" });
  expect(scroll).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
  scroll.mockRestore();
});

it("réessaie une liste indisponible et garde la dernière page pendant une coupure", async () => {
  const { view, lireReception } = ouvrir();
  lireReception.mockRejectedValueOnce(new TypeError("Hors ligne"));
  const alerte = await view.findByRole("alert");
  expect(alerte.textContent).toContain("Les fils sont indisponibles.");
  let repondre!: (valeur: Response) => void;
  lireReception.mockImplementationOnce(
    () =>
      new Promise((r) => {
        repondre = r;
      }),
  );
  fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }));
  await view.findByText("Chargement des fils…");
  repondre(Response.json(reception));
  await view.findByRole("button", { name: /Lettre neuve/ });
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Flux" }));
  await view.findByRole("heading", { name: "Flux" });
  lireReception.mockRejectedValueOnce(new TypeError("Coupure"));
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Réception" }));
  await view.findByText("La dernière liste chargée est affichée.");
  view.getByRole("button", { name: /Lettre neuve/ });
  fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
  await waitFor(() =>
    expect(
      view.queryByText("La dernière liste chargée est affichée."),
    ).toBeNull(),
  );
});

it("actualise une page en cours d’import et arrête de sonder après la fin de l’import ou une coupure", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const partielle = {
      ...reception,
      couverture: { import_en_cours: true, proportion_indexee: 0.5 },
    };
    const { view, lireReception } = ouvrir(partielle);
    await vi.advanceTimersByTimeAsync(0);
    view.getByRole("button", { name: /Lettre neuve/ });
    expect(lireReception).toHaveBeenCalledTimes(1);
    lireReception.mockRejectedValueOnce(new Error("Coupure"));
    await vi.advanceTimersByTimeAsync(1000);
    view.getByText("La dernière liste chargée est affichée.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(lireReception).toHaveBeenCalledTimes(2);
    lireReception
      .mockResolvedValueOnce(Response.json(partielle))
      .mockResolvedValueOnce(Response.json(boiteActualisee()));
    fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
    await vi.advanceTimersByTimeAsync(1000);
    view.getByRole("button", { name: /Lettre arrivée/ });
    await vi.advanceTimersByTimeAsync(3000);
    expect(lireReception).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

it("permet de reprendre le chargement des dossiers et d’ouvrir directement un dossier absent du catalogue", async () => {
  window.history.replaceState(null, "", "/dossier/8");
  let echouer!: (cause: Error) => void;
  const autreDossier = { id: 18, path: "Devis", role: null, hidden: false };
  const lireDossiers = vi
    .fn()
    .mockRejectedValueOnce(new Error("Coupure"))
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          echouer = reject;
        }),
    )
    .mockResolvedValue(Response.json({ folders: [autreDossier] }));
  const { view } = ouvrir(reception, lireDossiers);
  await view.findByRole("heading", { name: "Dossiers" });
  await view.findByRole("button", { name: /Lettre atelier/ });
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  const menu = await view.findByRole("dialog");
  await waitFor(() => expect(lireDossiers).toHaveBeenCalledTimes(2));
  expect(
    within(menu).queryByText("Les dossiers sont indisponibles."),
  ).toBeNull();
  echouer(new Error("Toujours hors ligne"));
  await within(menu).findByText("Les dossiers sont indisponibles.");
  fireEvent.click(within(menu).getByRole("button", { name: "Réessayer" }));
  await within(menu).findByRole("link", { name: "Devis" });
  expect(
    within(menu).queryByText("Les dossiers sont indisponibles."),
  ).toBeNull();
  expect(view.getByRole("heading", { name: "Dossiers" })).toBeTruthy();
});

it("remplace un lien direct vers le compte par la Réception sans quitter Pli", async () => {
  history.replaceState(null, "", "/admin");
  history.pushState(null, "", "/compte");
  const { view } = ouvrir();
  await view.findByRole("heading", { name: "Comptes et réglages" });
  const longueur = history.length;
  fireEvent.click(view.getByRole("button", { name: "Retour · Réception" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(location.pathname).toBe("/reception");
  expect(history.length).toBe(longueur);
  expect(view.queryByRole("button", { name: /^Retour/ })).toBeNull();
});

it("reprend le retour restauré au changement de boîte, avec son filtre", async () => {
  history.replaceState(null, "", "/flux?boite=3");
  history.pushState({ retour: "/flux", pliRetourBoite: 3 }, "", "/compte");
  const { view } = ouvrir();
  fireEvent.click(await view.findByRole("button", { name: "Retour · Flux" }));
  await view.findByRole("heading", { name: "Flux" });
  expect(location.search).toBe("?boite=3");
  const retour = view.getByRole("button", { name: "Retour · Réception" });
  expect(retour.hasAttribute("aria-keyshortcuts")).toBe(false);
});

it("garde le nom du dossier à travers le menu, l’avatar et deux retours", async () => {
  const { view } = ouvrir();
  fireEvent.click(await view.findByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Études" }));
  await view.findByRole("heading", { name: "Études" });
  fireEvent.click(view.getByRole("link", { name: "noa@recette.test" }));
  await view.findByRole("heading", { name: "Comptes et réglages" });
  fireEvent.click(view.getByRole("button", { name: "Retour · Études" }));
  await view.findByRole("heading", { name: "Études" });
  fireEvent.click(view.getByRole("button", { name: "Retour · Réception" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(view.queryByRole("button", { name: /^Retour/ })).toBeNull();
});

it("conserve l’origine lors des remplacements sans dupliquer la page ni la recherche", () => {
  history.replaceState(null, "", "/recherche?q=prive");
  const { historique, precedent } = historiqueCourrier(3);
  historique.set({ value: "/fil/123" });
  flush();
  expect(precedent()).toBe("/recherche");
  const longueur = history.length;
  historique.set({ value: "/fil/123" });
  historique.set({ value: "/fil/123/message/456", replace: true });
  expect(history.length).toBe(longueur);
  expect(historiqueCourrier(3).precedent()).toBe("/recherche");
  historique.set({ value: "/compte", state: { retour: "/fil/123" } });
  flush();
  expect(precedent()).toBe("/fil");
  expect(historiqueCourrier(4).precedent()).toBeUndefined();
});

it("ouvre le Screener depuis Réception et l’historique depuis l’avatar", async () => {
  const { view } = ouvrir();
  fireEvent.click(
    await view.findByRole("button", { name: /Nouveaux expéditeurs/ }),
  );
  await view.findByRole("heading", { name: "Nouveaux expéditeurs" });
  await view.findByText("Aucun nouvel expéditeur à trier.");
  // L’avatar mène à la page « Comptes et réglages », qui liste les rubriques.
  const avatar = view.container.querySelector<HTMLAnchorElement>(
    'header a[href="/compte"]',
  );
  if (!avatar) throw new Error("Avatar du compte absent");
  fireEvent.click(avatar);
  await view.findByRole("heading", { name: "Comptes et réglages" });
  expect(window.location.pathname).toBe("/compte");
  // Entrée dans la boîte, la session n’a connu aucun échec de fermeture.
  expect(
    view.queryByText(
      "Le service de messagerie est indisponible. Réessayez dans un instant.",
    ),
  ).toBeNull();
  fireEvent.click(
    within(view.getByRole("navigation", { name: "Rubriques" })).getByRole(
      "link",
      { name: "Historique du tri" },
    ),
  );
  await view.findByRole("heading", { name: "Historique du tri" });
  expect(window.location.pathname).toBe("/historique-du-tri");
  fireEvent.click(view.getByRole("button", { name: "Retour · Compte" }));
  await view.findByRole("heading", { name: "Comptes et réglages" });
  fireEvent.click(
    view.getByRole("button", { name: "Retour · Nouveaux expéditeurs" }),
  );
  await view.findByRole("heading", { name: "Nouveaux expéditeurs" });
});

it("annonce la sélection de la page et conserve ses cases pendant une visite du Flux", async () => {
  const { view, fetchMock } = ouvrir();
  const casePage = () =>
    view.getByRole<HTMLInputElement>("checkbox", {
      name: "Sélectionner la page",
    });
  const caseNeuve = () =>
    view.getByRole<HTMLInputElement>("checkbox", {
      name: "Sélectionner Lettre neuve",
    });
  const caseRelue = () =>
    view.getByRole<HTMLInputElement>("checkbox", {
      name: "Sélectionner Lettre relue",
    });
  await view.findByRole("checkbox", { name: "Sélectionner Lettre neuve" });
  expect(casePage().indeterminate).toBe(false);
  fireEvent.click(caseNeuve());
  await waitFor(() => expect(casePage().indeterminate).toBe(true));
  expect(casePage().checked).toBe(false);
  expect(view.getByRole("status").textContent).toBe("1 fil sélectionné sur 2");
  expect(caseNeuve().closest("li")?.dataset.choisi).toBe("oui");
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Flux" }));
  await view.findByText("Aucune lettre dans le Flux.");
  expect(view.queryByRole("button", { name: "Marquer comme lu" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Menu" }));
  fireEvent.click(await view.findByRole("link", { name: "Réception" }));
  await view.findByRole("checkbox", { name: "Sélectionner Lettre neuve" });
  expect(caseNeuve().checked).toBe(true);
  expect(caseRelue().checked).toBe(false);
  fireEvent.click(caseRelue());
  await waitFor(() => expect(casePage().checked).toBe(true));
  expect(casePage().indeterminate).toBe(false);
  fireEvent.click(caseRelue());
  await waitFor(() => expect(casePage().indeterminate).toBe(true));
  fireEvent.click(casePage());
  await waitFor(() => expect(caseRelue().checked).toBe(true));
  expect(casePage().indeterminate).toBe(false);
  expect(casePage().checked).toBe(true);
  expect(view.getByRole("status").textContent).toBe(
    "2 fils sélectionnés sur 2",
  );
  fireEvent.click(casePage());
  await waitFor(() => expect(caseNeuve().checked).toBe(false));
  expect(caseRelue().checked).toBe(false);
  expect(casePage().indeterminate).toBe(false);
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 2",
  );
  expect(
    fetchMock.mock.calls.some(([url]) => String(url).includes("/threads/")),
  ).toBe(false);
});

it("ouvre le guide depuis la Réception et en sort sans terminer par Retour", async () => {
  const { view, fetchMock } = ouvrir();
  const lien = await view.findByRole("link", { name: "Guide du tri" });
  expect(view.queryByRole("button", { name: /^Retour/ })).toBeNull();
  fireEvent.click(lien);
  await view.findByRole("heading", { name: "Où ranger vos mails ?" });
  const retour = view.getByRole("button", { name: "Retour · Réception" });
  expect(retour.getAttribute("aria-keyshortcuts")).toBe("Escape");
  fireEvent.click(retour);
  await view.findByRole("link", { name: "Guide du tri" });
  expect(
    fetchMock.mock.calls.filter(([url]) => url === "/api/v1/training"),
  ).toHaveLength(1);
});

it("range la lettre de recyclage lue dans les fils déjà vus", async () => {
  window.history.replaceState(null, "", "/reception");
  const { view, fetchMock } = ouvrir(reception, undefined, {
    recyclage_a_presenter: true,
    recyclage_recu_le: 1735732800,
  });
  const lettre = await waitFor(() => {
    const ligne = view.container.querySelector<HTMLElement>(
      '[data-lettre="recyclage"]',
    );
    if (!ligne) throw Error("Lettre d’accueil du recyclage absente");
    return ligne;
  });
  expect(lettre.closest("section")?.dataset.section).toBe("nouveaux");
  expect(lettre.getAttribute("href")).toBe("/recyclage/presentation");
  expect(lettre.querySelector("time")?.dateTime).toBe(
    "2025-01-01T12:00:00.000Z",
  );
  fireEvent.click(lettre);
  await view.findByRole("heading", { name: "Recyclez votre vieux courrier" });
  expect(view.getByRole("article").textContent).toContain("À noa@recette.test");
  const liens = view.getAllByRole("link", { name: "Régler le recyclage" });
  expect(liens.map((lien) => lien.getAttribute("href"))).toEqual([
    "/recyclage",
    "/recyclage",
  ]);
  await waitFor(() =>
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
      "/api/v1/recycling/presentation",
    ),
  );
  // Échap a le même effet que le bouton et respecte la section des fils lus.
  const retour = view.getByRole("button", { name: "Retour · Réception" });
  expect(retour.getAttribute("aria-keyshortcuts")).toBe("Escape");
  fireEvent.keyDown(document.body, { key: "Escape" });
  await view.findByRole("button", { name: /Lettre relue/ });
  expect(
    view.container.querySelector(
      '[data-section="deja_vus"] [data-lettre="recyclage"]',
    ),
  ).toBeTruthy();
});

it("ferme l’annonce du tri terminé, rendue en Réception après la dernière décision", async () => {
  window.history.replaceState(null, "", "/nouveaux-expediteurs");
  let attente = [expediteur];
  const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
    switch (String(url)) {
      case "/api/v1/session":
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      case "/api/v1/views/reception":
        return Response.json(reception);
      case "/api/v1/folders":
        return Response.json(dossiers);
      case "/api/v1/views/flux":
        return Response.json(page({ vue: "flux" }, [], []));
      case "/api/v1/views/justificatifs":
        return Response.json(page({ vue: "justificatifs" }, [], []));
      case "/api/v1/screener?details=true":
        return Response.json({
          compte: 3,
          revision: 1,
          expediteurs: attente,
          suite: null,
        });
      case "/api/v1/screener/decisions":
        attente = [];
        return Response.json({
          compte: 3,
          revision_compte: 9,
          decision: {
            adresse: expediteur.adresse,
            etat: "accepte",
            destination: "reception",
            revision: 2,
            date_decision: 200,
          },
        });
      default:
        throw new Error(`Route inattendue ${url}`);
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  const view = render(() => <App />);
  const ligne = await view.findByRole("article", { name: expediteur.adresse });
  fireEvent.click(within(ligne).getByRole("button", { name: "Oui" }));
  await view.findByText("Tous les nouveaux expéditeurs sont triés.");
  await view.findByRole("heading", { name: "Réception" });
  fireEvent.click(view.getByRole("button", { name: "Fermer l’annonce" }));
  await waitFor(() =>
    expect(
      view.queryByText("Tous les nouveaux expéditeurs sont triés."),
    ).toBeNull(),
  );
});
