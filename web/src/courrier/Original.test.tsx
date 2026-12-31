import { createRouter } from "@solidjs/router";
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import * as lectures from "../sync/lecture";
import { creerLectures, type Entete } from "../sync/lecture";
import * as documents from "./document-message";
import { documentMessage } from "./document-message";
import { Rendu } from "./Message";
import {
  ActionsMessage,
  type DemandeLettre,
  fermerOnglet,
  MessageSepare,
} from "./Original";

// Midi le 1er janvier 2025 à l’heure locale : la date affichée ne dépend pas du fuseau.
const MIDI = new Date(2025, 0, 1, 12).getTime() / 1000;

const message: Entete = {
  id: "1-2-3",
  nom: null,
  adresse: "alice@recette.test",
  objet: "<Premier>",
  date: MIDI,
  destinataires: {
    to: [{ name: "Noa", address: "noa@recette.test" }],
    cc: [{ name: null, address: "copie@recette.test" }],
  },
  non_lu: true,
};
const fil = "atelier/1";
function afficher(
  fetch: (url: string) => Promise<Response> | Response,
  m = message,
) {
  vi.stubGlobal("fetch", vi.fn(fetch));
  const cache = creerLectures(() => {});
  const transfert = vi.fn();
  const vue = render(() => (
    <main>
      <ActionsMessage
        message={m}
        fil={fil}
        cache={cache}
        ecrire={transfert}
        brouillon={(genre) => m.brouillons?.[genre]}
        enRedaction={false}
      />
    </main>
  ));
  const menu = vue.container.querySelector("details") as HTMLDetailsElement;
  async function plus() {
    menu.open = true;
    fireEvent(menu, new Event("toggle"));
    await vue.findByRole("button", { name: "Afficher les en-têtes" });
  }
  return { vue, cache, transfert, menu, plus };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

it("vise le message de chaque commande et rend le focus après la lecture des en-têtes bruts", async () => {
  const lecture = vi.fn(async (url: string) => {
    expect(url).toBe("/api/v1/messages/1-2-3/headers");
    return new Response("X-Trace: un\r\n deux");
  });
  const { vue, plus, transfert, menu } = afficher(lecture);
  expect(vue.queryByText("Télécharger l’EML")).toBeNull();
  expect(vue.queryByRole("alert")).toBeNull();
  const resume = menu.querySelector("summary");
  if (!resume) throw Error("Déclencheur du menu Plus absent.");
  const focusMenu = vi.spyOn(resume, "focus");
  const focusBouton = vi.spyOn(HTMLButtonElement.prototype, "focus");
  await plus();
  expect(
    vue.getByRole("link", { name: "Télécharger l’EML" }).getAttribute("href"),
  ).toBe("/api/v1/messages/1-2-3/eml");
  expect(
    vue.getByRole("link", { name: "Ouvrir séparément" }).getAttribute("href"),
  ).toBe("/message/atelier%2F1/1-2-3");
  fireEvent.click(
    vue.getByRole("button", { name: "Transférer en pièce jointe" }),
  );
  expect(transfert).toHaveBeenCalledExactlyOnceWith("forward-eml");
  expect(menu.open).toBe(false);
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Afficher les en-têtes" }));
  const fermer = await vue.findByRole("button", { name: "Fermer" });
  expect(menu.open).toBe(false);
  expect(vue.container.querySelector("pre")?.textContent).toBe(
    "X-Trace: un\r\n deux",
  );
  await waitFor(() => expect(document.activeElement).toBe(fermer));
  expect(focusMenu).toHaveBeenLastCalledWith({ preventScroll: true });
  expect(focusBouton).toHaveBeenLastCalledWith({ preventScroll: true });
  focusMenu.mockClear();
  fireEvent.click(fermer);
  expect(focusMenu).toHaveBeenCalledWith({ preventScroll: true });
  await waitFor(() => expect(vue.queryByRole("region")).toBeNull());
  expect(document.activeElement).toBe(menu.querySelector("summary"));
});

it("se passe d’une demande de la barre du fil quand elle n’en fait pas", async () => {
  const erreurs = vi.spyOn(console, "error");
  const { plus } = afficher(() => new Response(""));
  await plus();
  // Sans barre du fil, l’effet qui lit sa demande ne lève rien.
  expect(erreurs).not.toHaveBeenCalled();
});

it("replie le menu Plus et ferme les en-têtes bruts par Échap, en rendant le focus à Plus", async () => {
  const { vue, plus, menu } = afficher(
    vi.fn(async () => new Response("X-Trace: un")),
  );
  const resume = menu.querySelector("summary") as HTMLElement;
  // Le nom du menu commence par son libellé visible.
  expect(resume.getAttribute("aria-label")).toMatch(
    /^Plus · Actions pour ce message · /,
  );
  await plus();
  const imprimer = vue.getByRole("button", { name: "Imprimer" });
  imprimer.focus();
  // Une autre touche laisse le menu ouvert.
  expect(fireEvent.keyDown(imprimer, { key: "Tab" })).toBe(true);
  expect(menu.open).toBe(true);
  expect(fireEvent.keyDown(imprimer, { key: "Escape" })).toBe(false);
  expect(menu.open).toBe(false);
  expect(document.activeElement).toBe(resume);
  // Menu replié, Échap passe son chemin.
  expect(fireEvent.keyDown(resume, { key: "Escape" })).toBe(true);
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Afficher les en-têtes" }));
  const fermer = await vue.findByRole("button", { name: "Fermer" });
  await waitFor(() => expect(document.activeElement).toBe(fermer));
  expect(fireEvent.keyDown(fermer, { key: "Enter" })).toBe(true);
  const rendu = vi.spyOn(resume, "focus");
  expect(fireEvent.keyDown(fermer, { key: "Escape" })).toBe(false);
  await waitFor(() => expect(vue.queryByRole("region")).toBeNull());
  expect(document.activeElement).toBe(resume);
  // Le focus revient sans faire défiler la page.
  expect(rendu).toHaveBeenCalledWith({ preventScroll: true });
});

const feuilleImpression = (titre: string, element: Element | null) =>
  element?.tagName === "IFRAME" && titre === "Imprimer";

it("imprime le corps assaini et les participants de la lettre, y compris depuis le cache", async () => {
  const appel = vi.fn(async () =>
    Response.json({
      etat: "disponible",
      contenu: {
        html: '<p>Lettre à imprimer</p><img src="cid:pli-0" alt="Illustration">',
        pieces: [],
        images: [
          {
            type: "distante",
            url: "https://images.recette.test/illustration.jpg",
          },
        ],
      },
    }),
  );
  const { vue, plus, cache } = afficher(appel);
  await cache.corps(message.id).charger();
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Imprimer" }));
  const cadre = (await vue.findByTitle(feuilleImpression)) as HTMLIFrameElement;
  const doc = new DOMParser().parseFromString(cadre.srcdoc, "text/html");
  expect(doc.querySelector("h1")?.textContent).toBe("<Premier>");
  expect(doc.querySelector("header")?.textContent).toContain(
    "alice@recette.test, Noa <noa@recette.test>, copie@recette.test",
  );
  expect(doc.querySelector("header")?.textContent).toContain(
    "1 janvier 2025 à 12:00",
  );
  expect(doc.body.textContent).toContain("Lettre à imprimer");
  expect(doc.querySelector("img")?.hasAttribute("src")).toBe(false);
  expect(cadre.sandbox?.contains("allow-scripts") ?? false).toBe(false);
  expect(appel).toHaveBeenCalledTimes(1);
  const feuille = cadre.contentWindow as Window;
  const imprimer = vi.spyOn(feuille, "print").mockImplementation(() => {});
  fireEvent.load(cadre);
  expect(imprimer).toHaveBeenCalledOnce();
  feuille.dispatchEvent(new Event("afterprint"));
  await waitFor(() => expect(vue.queryByTitle(feuilleImpression)).toBeNull());
});

it("annonce un échec, réessaie le même original et écarte une réponse tardive", async () => {
  const lente = reponseRetenue();
  const appel = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockReturnValueOnce(lente.promise)
    .mockResolvedValueOnce(new Response("Subject: récent"));
  const { vue, plus } = afficher(appel);
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Afficher les en-têtes" }));
  await vue.findByRole("alert");
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Afficher les en-têtes" }));
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Afficher les en-têtes" }));
  await vue.findByText("Subject: récent");
  lente.resolve(new Response("Subject: périmé"));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  expect(vue.queryByText("Subject: périmé")).toBeNull();
});

it("une erreur de chargement du corps annonce aussi que l’original est indisponible", async () => {
  const { vue, plus } = afficher(async () => new Response("", { status: 503 }));
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Imprimer" }));
  await vue.findByRole("alert");
  expect(vue.queryByTitle(feuilleImpression)).toBeNull();
});

it("une impression indisponible ne produit aucune feuille", async () => {
  const { vue, plus } = afficher(async () =>
    Response.json({ etat: "indisponible" }),
  );
  await plus();
  fireEvent.click(vue.getByRole("button", { name: "Imprimer" }));
  await vue.findByRole("alert");
  expect(vue.queryByTitle(feuilleImpression)).toBeNull();
});

it("garde le cadre déjà dessiné quand aucune image intégrée n’a pu être lue", async () => {
  const retour = reponseRetenue<Map<number, string>>();
  const charger = vi
    .spyOn(lectures, "imagesIntegrees")
    .mockReturnValueOnce(retour.promise);
  const analyser = vi.spyOn(documents, "documentMessage");
  const vue = render(() => (
    <Rendu
      id="1-2-3"
      contenu={{
        html: '<p>Lettre</p><img src="cid:pli-0" alt="Illustration">',
        pieces: [],
        images: [{ type: "integree", partie: 2 }],
      }}
    />
  ));
  const cadre = await vue.findByTitle("Contenu du message");
  expect(charger).toHaveBeenCalledOnce();
  const analyses = analyser.mock.calls.length;
  expect(analyses).toBeGreaterThan(0);
  retour.resolve(new Map());
  await retour.promise;
  flush();
  expect(analyser).toHaveBeenCalledTimes(analyses);
  expect(vue.getByTitle("Contenu du message")).toBe(cadre);
});

it("retire aussi une référence d’image sans entrée dans le message", () => {
  const contenu = {
    html: '<img src="cid:pli-9" alt="Absente">',
    images: [],
    pieces: [],
  };
  for (const distantes of [new Map(), false] as const) {
    const texte = documentMessage(contenu, distantes, new Map()).srcdoc;
    const doc = new DOMParser().parseFromString(texte, "text/html");
    expect(doc.querySelector("img")?.hasAttribute("src")).toBe(false);
  }
});

it("laisse le lien revenir au fil si la fenêtre a un historique ou refuse de se fermer", () => {
  const close = vi.fn();
  for (const closed of [true, false]) {
    expect(fermerOnglet({ history: { length: 1 }, close, closed })).toBe(
      closed,
    );
  }
  expect(close).toHaveBeenCalledTimes(2);
  close.mockClear();
  expect(fermerOnglet({ history: { length: 3 }, close, closed: false })).toBe(
    false,
  );
  expect(close).not.toHaveBeenCalled();
});

it.each([
  ["1-2-3", true],
  ["inconnu", false],
] as const)("ouvre le permalien %s en lecture seule", async (id, visible) => {
  history.replaceState(null, "", `/message/atelier%2F1/${id}`);
  const entetes = reponseRetenue();
  const appel = vi.fn(async (url: string) =>
    url.includes("/threads/")
      ? entetes.promise
      : Response.json({
          etat: "disponible",
          contenu: { html: "Un courrier", pieces: [], images: [] },
        }),
  );
  vi.stubGlobal("fetch", appel);
  const cache = creerLectures(() => {});
  const Routeur = createRouter({
    routes: [
      {
        path: "/message/:fil/:id",
        component: () => <MessageSepare cache={cache} />,
      },
    ],
  });
  const vue = render(() => <Routeur>{(route) => route.children}</Routeur>);
  await vue.findByText("Chargement du message…");
  entetes.resolve(Response.json([message]));
  if (visible) {
    await vue.findByTitle("Contenu du message");
    expect(vue.container.querySelector("time")?.textContent).toBe(
      "1 janvier 2025 à 12:00",
    );
    expect(vue.getByRole("heading").textContent).toBe("<Premier>");
  } else await vue.findByText("Ce fil est indisponible.");
  expect(vue.getByText("Fermer le message").getAttribute("href")).toBe(
    `/fil/atelier%2F1/message/${id}`,
  );
  expect(appel.mock.calls.some(([url]) => url.endsWith("/open"))).toBe(false);
});

it("affiche les en-têtes demandés depuis la barre du fil pour cette seule lettre", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("X-Trace: barre")),
  );
  const [demande, demander] = createSignal<DemandeLettre>();
  const vue = render(() => (
    <ActionsMessage
      message={message}
      fil={fil}
      cache={creerLectures(() => {})}
      ecrire={() => {}}
      brouillon={() => undefined}
      enRedaction={false}
      demande={demande}
    />
  ));
  // Hors de la zone de défilement, la barre du fil peut aussi
  // déclencher une commande pendant que le menu est ouvert.
  const menu = vue.container.querySelector("details") as HTMLDetailsElement;
  menu.open = true;
  fireEvent(menu, new Event("toggle"));
  await vue.findByRole("group", { name: "Actions pour ce message" });
  // Une demande pour une autre lettre ne la concerne pas.
  demander({ id: "9-9-9", action: "entetes" });
  flush();
  expect(fetch).not.toHaveBeenCalled();
  expect(menu.open).toBe(true);
  demander({ id: message.id, action: "entetes" });
  await vue.findByRole("button", { name: "Fermer" });
  expect(menu.open).toBe(false);
  expect(fetch).toHaveBeenCalledWith(
    "/api/v1/messages/1-2-3/headers",
    expect.anything(),
  );
  expect(vue.container.querySelector("pre")?.textContent).toBe(
    "X-Trace: barre",
  );
});

it("ancre le menu aux trois points et choisit le côté le plus dégagé au redimensionnement", async () => {
  const { vue, menu, plus } = afficher(() => new Response());
  const bouton = menu.querySelector("summary") as HTMLElement;
  const milieu = window.innerHeight / 2;
  const position = vi
    .spyOn(bouton, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(352, milieu - 22, 44, 44));
  await plus();
  const panneau = vue.getByRole("group", { name: "Actions pour ce message" });
  expect(panneau.hasAttribute("data-dessus")).toBe(false);
  expect(panneau.style.getPropertyValue("--decalage")).toBe(`${milieu + 22}px`);
  expect(panneau.style.getPropertyValue("--droite")).toBe(
    `${window.innerWidth - 396}px`,
  );
  position.mockReturnValue(new DOMRect(222, window.innerHeight - 64, 44, 44));
  fireEvent(window, new Event("resize"));
  expect(panneau.hasAttribute("data-dessus")).toBe(true);
  expect(panneau.style.getPropertyValue("--decalage")).toBe("64px");
  expect(panneau.style.getPropertyValue("--droite")).toBe(
    `${window.innerWidth - 266}px`,
  );
  fireEvent.pointerDown(panneau);
  fireEvent.focusIn(bouton);
  fireEvent.click(panneau);
  expect(menu.open).toBe(true);
  fireEvent.pointerDown(document.body);
  expect(menu.open).toBe(false);
  await plus();
  fireEvent.focusIn(document.body);
  expect(menu.open).toBe(false);
  await plus();
  fireEvent(window, new Event("blur"));
  expect(menu.open).toBe(false);
  await plus();
  const zone = vue.getByRole("main");
  fireEvent.scroll(zone);
  expect(menu.open).toBe(false);
  await plus();
  vue.unmount();
  fireEvent.scroll(zone);
  fireEvent.pointerDown(document.body);
  fireEvent.focusIn(document.body);
  fireEvent(window, new Event("blur"));
  fireEvent(window, new Event("resize"));
  expect(menu.open).toBe(true);
  expect(position).toHaveBeenCalledTimes(2);
});

it.each([
  ["Renée", "Renée"],
  [null, message.adresse],
])("ouvre la fiche du bon expéditeur (%s)", async (nom, affiche) => {
  const { vue, plus } = afficher(() => new Response(), { ...message, nom });
  await plus();
  const fiche = vue.getByRole("link", { name: `Voir la fiche de ${affiche}` });
  expect(fiche.getAttribute("href")).toBe(
    "/correspondant#alice%40recette.test",
  );
  expect(JSON.parse(fiche.getAttribute("state") ?? "null")).toEqual({
    nom,
    fil,
  });
});

it("Tab entre dans les actions depuis les trois points, sans intercepter les raccourcis du navigateur", async () => {
  const { vue, menu, plus } = afficher(() => new Response());
  await plus();
  const bouton = menu.querySelector("summary") as HTMLElement;
  bouton.focus();
  for (const modif of [
    { shiftKey: true },
    { metaKey: true },
    { altKey: true },
    { ctrlKey: true },
  ]) {
    expect(fireEvent.keyDown(bouton, { key: "Tab", ...modif })).toBe(true);
  }
  const evenement = new KeyboardEvent("keydown", {
    key: "Tab",
    cancelable: true,
  });
  evenement.preventDefault();
  fireEvent(bouton, evenement);
  expect(fireEvent.keyDown(bouton, { key: "Enter" })).toBe(true);
  expect(document.activeElement).toBe(bouton);
  const repondre = vue.getByRole("button", { name: "Répondre" });
  const focus = vi.spyOn(repondre, "focus");
  expect(fireEvent.keyDown(bouton, { key: "Tab" })).toBe(false);
  expect(document.activeElement).toBe(repondre);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  vue.unmount();
  expect(fireEvent.keyDown(bouton, { key: "Tab" })).toBe(true);
});
