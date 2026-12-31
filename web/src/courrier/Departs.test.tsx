import {
  createEvent,
  fireEvent,
  render,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import catalogue from "../../tests/dossiers.json";
import { fil, page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import { connexionFr } from "../i18n/fr";
import type { Dossier, Fil } from "../sync";
import Courrier from "./Courrier";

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
afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

const { inbox, atelier, classement, envoyes, archives, corbeille, reclames } =
  catalogue as Record<string, Dossier>;

interface Demande {
  id: string;
  type: string;
  vue: string;
  cibles: string[];
  destination?: number;
  pile?: string;
}

interface Options {
  fils: Fil[];
  dossiers?: Dossier[];
  route?: string;
  serie?: boolean;
}

// Le faux serveur garde les fils de la boîte et conclut chaque archivage dès sa réponse.
function ouvrir(options: Options) {
  const serveur = {
    fils: options.fils,
    dossiers: options.dossiers || [inbox, archives],
    revision: 2,
    refus: [] as string[],
    retenue: Promise.resolve(),
    demandes: [] as Demande[],
    choix: [] as number[],
    choixRefuse: false,
    // La liste entière peut compter plus de fils que la page servie.
    horsPage: 0,
    total: () => serveur.fils.length + serveur.horsPage,
  };
  const liste = (portee: object) =>
    Response.json({
      ...page(serveur.fils, null, serveur.revision),
      vue: undefined,
      total: serveur.total(),
      ...portee,
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const chemin = String(url).replace("/api/v1", "");
      if (chemin === "/session")
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      if (chemin === "/folders")
        return Response.json({ folders: serveur.dossiers });
      if (chemin === "/folders/archive") {
        const { dossier }: { dossier: number } = JSON.parse(String(init?.body));
        serveur.choix.push(dossier);
        if (serveur.choixRefuse)
          return Response.json(
            { code: "dossier_invalide", message: "Refusé." },
            { status: 422 },
          );
        serveur.dossiers = serveur.dossiers.map((d) =>
          d.id === dossier ? { ...d, role: "archive" } : d,
        );
        return Response.json({ folders: serveur.dossiers });
      }
      if (chemin === "/views/reception") return liste({ vue: "reception" });
      if (chemin === "/views/flux") return liste({ vue: "flux" });
      if (chemin === "/views/favoris") return liste({ vue: "favoris" });
      const dossier = chemin.match(/^\/folders\/(\d+)\/messages$/);
      if (dossier) return liste({ dossier: Number(dossier[1]) });
      if (chemin === "/operations") {
        const demande: Demande = JSON.parse(String(init?.body));
        serveur.demandes.push(demande);
        await serveur.retenue;
        const confirmes = demande.cibles.filter(
          (id) => !serveur.refus.includes(id),
        );
        // Un vidage confirmé emporte toute la liste, les autres départs leurs seuls fils.
        // Une copie ne retire rien.
        const vide = demande.type === "vider_dossier" && confirmes.length;
        const partis = demande.type === "copier" ? [] : confirmes;
        serveur.fils = serveur.fils.filter(
          (f) => !vide && !partis.includes(f.id),
        );
        if (vide) serveur.horsPage = 0;
        serveur.revision++;
        return Response.json({
          ...demande,
          etat: confirmes.length ? "confirmee" : "refusee",
          revision: serveur.revision,
          resultats: demande.cibles.map((id) => ({
            id,
            etat: confirmes.includes(id) ? "confirme" : "refuse",
          })),
        });
      }
      if (chemin.startsWith("/threads/")) {
        const id = decodeURIComponent(chemin.slice("/threads/".length));
        // Le fil « duo » réunit deux lettres, les autres une seule.
        const lettres = id === "duo" ? ["duo-1", "duo-2"] : [`${id}-1`];
        return Response.json(
          lettres.map((lettre) => ({
            id: lettre,
            objet: `Lettre ${id}`,
            nom: "Noa",
            adresse: "noa@recette.test",
            destinataires: {},
            date: 1735689600,
            non_lu: false,
          })),
        );
      }
      if (chemin.startsWith("/messages/"))
        return Response.json({
          etat: "disponible",
          version: 1,
          contenu: { html: "<p>Texte</p>", images: [], pieces: [] },
        });
      throw new Error(`Route inattendue ${url}`);
    }),
  );
  window.history.replaceState(null, "", options.route || "/reception");
  const view = render(() =>
    options.serie ? (
      <Courrier
        conseils={[]}
        actualiserConseils={vi.fn()}
        compte={3}
        adresse="noa@recette.test"
        textes={connexionFr}
        fermer={async () => {}}
        echec={false}
        lectureEnSerie
      />
    ) : (
      <App />
    ),
  );
  const ligne = (id: string) =>
    view.getByRole("button", { name: new RegExp(`Lettre ${id}`) });
  const absente = (id: string) =>
    view.queryByRole("button", { name: new RegExp(`Lettre ${id}`) }) === null;
  return {
    view,
    serveur,
    ligne,
    absente,
    avatar: (id: string) =>
      within(
        ligne(id).parentElement as HTMLElement,
      ).getByRole<HTMLInputElement>("checkbox"),
    section: (id: string) => ligne(id).closest("section")?.dataset.section,
    envois: () =>
      serveur.demandes.map(({ type, vue, cibles }) => [type, vue, ...cibles]),
    commande: (nom: string) => view.queryByRole("button", { name: nom }),
    // Le catalogue des dossiers se charge quand la commande apparaît.
    // Une fois reçu, le geste n’attend plus le réseau.
    async archiver(commande = "Archiver la sélection") {
      const bouton = await view.findByRole("button", { name: commande });
      await new Promise((reprendre) => setTimeout(reprendre, 0));
      fireEvent.click(bouton);
    },
    retenir() {
      const retenue = reponseRetenue<void>();
      serveur.retenue = retenue.promise;
      return () => retenue.resolve();
    },
  };
}

const lignes = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-fil]")).map(
    (ligne) => ligne.dataset.fil,
  );

it("ouvre dès la première coche une barre d’outils dont les touches valent les boutons", async () => {
  const { view, serveur, avatar, envois } = ouvrir({
    fils: [fil("a", 40, false), fil("b", 30), fil("c", 20)],
  });
  await view.findByRole("button", { name: /Lettre a/ });
  const barre = () =>
    view.queryByRole("toolbar", { name: "Actions sur la sélection" });
  expect(barre()).toBeNull();
  fireEvent.click(avatar("b"));
  const outils = await view.findByRole("toolbar", {
    name: "Actions sur la sélection",
  });
  // Collée en haut pendant le défilement, elle dit la touche de chaque action.
  expect(outils.closest("[data-actif]")).not.toBeNull();
  // Le nom de chaque bouton, son raccourci, puis l’indice affiché à côté du libellé.
  const touches = Object.fromEntries(
    within(outils)
      .getAllByRole("button")
      .map((b) => [
        b.getAttribute("aria-label") ?? b.textContent,
        [
          b.getAttribute("aria-keyshortcuts"),
          b.querySelector("[data-touche]")?.getAttribute("data-touche"),
        ],
      ]),
  );
  expect(touches).toMatchObject({
    "Répondre plus tard": ["L", "L"],
    "Mettre de côté": ["A", "A"],
    "Marquer comme lu": ["Shift+I", "Maj+I"],
    "Marquer comme non lu": ["Shift+U", "Maj+U"],
    "Archiver la sélection": ["E", "E"],
    "Supprimer la sélection": ["Delete #", "Suppr"],
    Plus: ["M", "M"],
    "Fermer la sélection": ["Escape", "Échap"],
  });
  // Sur téléphone, le pictogramme reste visible et le nom complet reste accessible.
  for (const [nom, court] of [
    ["Répondre plus tard", "Plus tard"],
    ["Mettre de côté", "De côté"],
    ["Marquer comme lu", "Lu"],
    ["Marquer comme non lu", "Non lu"],
    ["Archiver la sélection", "Archiver"],
    ["Supprimer la sélection", "Supprimer"],
    ["Plus", "Plus"],
  ]) {
    const bouton = within(outils).getByRole("button", { name: nom });
    expect(within(outils).getByText(court, { selector: "button" })).toBe(
      bouton,
    );
    expect(within(bouton).getByRole("img", { name: nom })).toBeTruthy();
  }
  // Maj+I marque la sélection comme lue ; vidée, la sélection referme la barre.
  fireEvent.keyDown(document.body, { key: "I", shiftKey: true });
  await waitFor(() =>
    expect(envois()).toContainEqual(["lu", "reception", "b"]),
  );
  await waitFor(() => expect(barre()).toBeNull());
  // L range la nouvelle sélection dans Répondre plus tard.
  fireEvent.click(avatar("c"));
  await view.findByRole("toolbar", { name: "Actions sur la sélection" });
  fireEvent.keyDown(document.body, { key: "l" });
  await waitFor(() =>
    expect(serveur.demandes.at(-1)).toMatchObject({
      type: "marquer_pile",
      pile: "repondre_plus_tard",
      cibles: ["c"],
    }),
  );
  // Fermer vide la sélection sans rien envoyer.
  fireEvent.click(avatar("a"));
  const avant = serveur.demandes.length;
  fireEvent.click(
    await view.findByRole("button", { name: "Fermer la sélection" }),
  );
  await waitFor(() => expect(barre()).toBeNull());
  expect(avatar("a").checked).toBe(false);
  expect(serveur.demandes).toHaveLength(avant);
  // Sans sélection, les touches de la barre ne font rien.
  fireEvent.keyDown(document.body, { key: "e" });
  expect(serveur.demandes).toHaveLength(avant);
});

it("archive la sélection dès le geste et ne propose à la reprise que le fil refusé", async () => {
  const {
    view,
    serveur,
    ligne,
    absente,
    avatar,
    section,
    envois,
    archiver,
    retenir,
  } = ouvrir({ fils: [fil("a", 40, false), fil("b", 30), fil("c", 20)] });
  await view.findByRole("button", { name: /Lettre a/ });
  serveur.refus = ["c"];
  const liberer = retenir();
  fireEvent.click(avatar("b"));
  fireEvent.click(avatar("c"));
  const commande = await view.findByRole("button", {
    name: "Archiver la sélection",
  });
  const globale = view.getByRole<HTMLInputElement>("checkbox", {
    name: "Sélectionner la page",
  });
  commande.focus();
  await archiver();
  // La réponse est retenue : B et C ont déjà quitté la liste, A garde sa section.
  expect(lignes()).toEqual(["a"]);
  const confirmation = () =>
    view.container.querySelector("[data-confirmation]")?.textContent;
  expect(confirmation()).toBeUndefined();
  // Le lecteur d’écran entend le geste, sans relire la liste.
  await waitFor(() =>
    expect(view.container.querySelector("[data-annonces]")?.textContent).toBe(
      "2 fils archivés",
    ),
  );
  expect(section("a")).toBe("deja_vus");
  expect(within(ligne("a")).getByText("Lu")).toBeTruthy();
  expect(envois()).toEqual([["archiver", "reception", "b", "c"]]);
  // L’état transitoire se lit sans couleur, à côté du décompte ajusté.
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 1Archivage en attente pour 2 fils.",
  );
  expect(view.queryByRole("alert")).toBeNull();
  // Les commandes du lot ont disparu : le focus rejoint la case de la page.
  expect(commande.isConnected).toBe(false);
  expect(document.activeElement).toBe(globale);
  liberer();
  expect((await view.findByRole("alert")).textContent).toBe(
    "Modification non confirmée pour 1 fil.",
  );
  await waitFor(() => expect(lignes()).toEqual(["c", "a"]));
  await waitFor(() => expect(confirmation()).toBe("1 fil archivé"));
  // Seul C, refusé, revient coché. B est parti pour de bon.
  expect(section("c")).toBe("nouveaux");
  expect(avatar("c").checked).toBe(true);
  expect(avatar("a").checked).toBe(false);
  expect(absente("b")).toBe(true);
  expect(view.getByRole("status").textContent).toBe("1 fil sélectionné sur 2");
  // La reprise n’envoie que le fil refusé.
  serveur.refus = [];
  await archiver();
  await waitFor(() => expect(lignes()).toEqual(["a"]));
  expect(envois()[1]).toEqual(["archiver", "reception", "c"]);
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  // L’état transitoire s’efface quand la messagerie a confirmé.
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "0 fils sélectionnés sur 1",
    ),
  );
});

it("donne le focus au titre quand l’archivage vide la liste", async () => {
  const { view, avatar, archiver, retenir } = ouvrir({ fils: [fil("b", 30)] });
  await view.findByRole("button", { name: /Lettre b/ });
  const liberer = retenir();
  fireEvent.click(avatar("b"));
  const commande = await view.findByRole("button", {
    name: "Archiver la sélection",
  });
  commande.focus();
  const titre = view.getByRole("heading", { name: "Réception" });
  const focus = vi.spyOn(titre, "focus");
  await archiver();
  expect(lignes()).toEqual([]);
  expect(document.activeElement).toBe(titre);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  expect(view.getByRole("status").textContent).toBe(
    "Archivage en attente pour 1 fil.",
  );
  expect(view.getByRole("button", { name: "Menu" })).toBeTruthy();
  liberer();
  await waitFor(() => expect(view.getByRole("status").textContent).toBe(""));
  expect(view.getByText("Aucun nouveau fil.")).toBeTruthy();
});

it("ne propose pas d’archiver depuis le dossier qui reçoit les archives", async () => {
  const { view, avatar } = ouvrir({
    fils: [fil("b", 30)],
    route: "/dossier/7",
  });
  await view.findByRole("button", { name: /Lettre b/ });
  fireEvent.click(avatar("b"));
  await view.findByRole("button", { name: "Marquer comme lu" });
  await view.findByRole("heading", { name: "Archives" });
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Archiver la sélection" }),
    ).toBeNull(),
  );
  // Un dossier ne range pas sa sélection dans une pile.
  expect(view.queryByRole("button", { name: "Répondre plus tard" })).toBeNull();
  expect(view.queryByRole("button", { name: "Mettre de côté" })).toBeNull();
});

it("sous la lettre, une barre compacte dit ses touches, E archive et Plus marque non lu", async () => {
  const { view, envois, archiver } = ouvrir({
    fils: [fil("a", 40), fil("duo", 30), fil("c", 20)],
  });
  fireEvent.click(await view.findByRole("button", { name: /Lettre duo/ }));
  await view.findByRole("heading", { name: "Lettre duo" });
  // Le catalogue des dossiers chargé, E archive sans attendre le réseau.
  await archiver("Plus");
  const touches = (nom: string) =>
    view.getByRole("button", { name: nom }).getAttribute("aria-keyshortcuts");
  expect(
    [
      "Répondre",
      "Répondre plus tard",
      "Mettre de côté",
      "Archiver le fil",
      "Plus",
    ].map(touches),
  ).toEqual(["R", "L", "A", "E", "M"]);
  for (const nom of ["Archiver le fil", "Plus"]) {
    const bouton = view.getByRole("button", { name: nom });
    expect(within(bouton).getByRole("img", { name: nom })).toBeTruthy();
  }
  // Plus réunit le reste, Répondre à tous et Supprimer compris.
  const menu = view.getByRole("group", { name: "Plus" });
  expect(menu.getAttribute("tabindex")).toBe("-1");
  expect(touches("Copier")).toBeNull();
  for (const nom of ["Déplacer", "Copier"]) {
    const bouton = within(menu).getByRole("button", { name: nom });
    expect(bouton.textContent).toMatch(new RegExp(`${nom}…$`));
  }
  expect(
    view
      .getByRole("button", { name: "Répondre" })
      .querySelector('[data-touche="R"]'),
  ).toBeTruthy();
  expect(menu.querySelector('[data-touche="R"]')).toBeNull();
  expect(
    [
      "Transférer",
      "Classer…",
      "Déplacer",
      "Supprimer le fil",
      "Marquer comme non lu",
    ].map(touches),
  ).toEqual(["F", "B", "V", "T", "U"]);
  within(menu).getByRole("heading", { name: "Options du fil" });
  for (const nom of [
    "Répondre à tous",
    "Transférer",
    "Marquer comme non lu",
    "Imprimer",
    "Supprimer le fil",
    "Déplacer",
  ])
    within(menu).getByRole("button", { name: nom });
  within(menu).getByRole("button", { name: "Afficher les en-têtes" });
  within(menu).getByRole("link", { name: "Télécharger l’EML" });
  fireEvent.click(view.getByRole("button", { name: "Plus" }));
  fireEvent.keyDown(document.body, { key: "e" });
  await view.findByRole("heading", { name: "Réception" });
  expect(envois()).toEqual([["archiver", "reception", "duo"]]);
  // Marquer comme non lu, depuis Plus, rend la liste.
  fireEvent.click(view.getByRole("button", { name: /Lettre a/ }));
  await view.findByRole("heading", { name: "Lettre a" });
  fireEvent.click(view.getByRole("button", { name: "Plus" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Marquer comme non lu" }),
  );
  await view.findByRole("heading", { name: "Réception" });
  expect(envois()[1]).toEqual(["non_lu", "reception", "a"]);
});

it("réserve les touches du menu aux actions visibles et laisse les raccourcis du navigateur intacts", async () => {
  const { view, envois, archiver } = ouvrir({ fils: [fil("duo", 30)] });
  fireEvent.click(await view.findByRole("button", { name: /Lettre duo/ }));
  const plus = await view.findByRole("button", { name: "Plus" });
  expect(fireEvent.keyDown(plus, { key: "t" })).toBe(true);
  await archiver("Plus");
  expect(document.activeElement).toBe(plus);
  const menu = view.getByRole("group", { name: "Plus" });
  const classer = within(menu).getByRole("button", { name: "Classer…" });
  for (const modif of [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
    { repeat: true },
  ])
    expect(fireEvent.keyDown(classer, { key: "t", ...modif })).toBe(true);
  const traite = new KeyboardEvent("keydown", {
    key: "t",
    bubbles: true,
    cancelable: true,
  });
  traite.preventDefault();
  fireEvent(classer, traite);
  expect(envois()).toEqual([]);
  expect(classer.getAttribute("aria-expanded")).toBe("false");
  expect(fireEvent.keyDown(plus, { key: "b" })).toBe(false);
  const flux = await within(menu).findByRole("button", {
    name: "Classer dans le Flux",
  });
  expect(flux.querySelector("svg")).toBeTruthy();
  expect(classer.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(classer);
  expect(
    within(menu).queryByRole("button", { name: "Supprimer le fil" }),
  ).toBeNull();
  expect(fireEvent.keyDown(flux, { key: "t" })).toBe(true);
  expect(envois()).toEqual([]);
  fireEvent.click(classer);
  await within(menu).findByRole("button", { name: "Supprimer le fil" });
  expect(fireEvent.keyDown(classer, { key: "T" })).toBe(false);
  await view.findByRole("heading", { name: "Réception" });
  expect(envois()).toEqual([["corbeille", "reception", "duo"]]);
});

it("sous la lettre, Plus se replie quand le focus part ailleurs, pas vers lui ni en son sein", async () => {
  const { view } = ouvrir({ fils: [fil("a", 40), fil("duo", 30)] });
  fireEvent.click(await view.findByRole("button", { name: /Lettre duo/ }));
  await view.findByRole("heading", { name: "Lettre duo" });
  const plus = view.getByRole("button", { name: "Plus" });
  fireEvent.click(plus);
  const menu = () => view.queryByRole("group", { name: "Plus" });
  const ouvert = menu();
  if (!ouvert) throw Error("Menu Plus absent.");
  const transferer = within(ouvert).getByRole("button", { name: "Transférer" });
  const imprimer = within(ouvert).getByRole("button", { name: "Imprimer" });
  // Un clic hors de ses commandes le garde ouvert.
  fireEvent.click(ouvert);
  // Le focus va d’une commande à l’autre, revient à Plus ou quitte la page : il reste.
  fireEvent.focusOut(transferer, { relatedTarget: imprimer });
  fireEvent.focusOut(imprimer, { relatedTarget: plus });
  fireEvent.focusOut(imprimer, { relatedTarget: null });
  flush();
  expect(menu()).toBe(ouvert);
  // Parti ailleurs dans la page, il se replie.
  fireEvent.focusOut(imprimer, {
    relatedTarget: view.getByRole("button", { name: "Répondre" }),
  });
  await waitFor(() => expect(menu()).toBeNull());
});

it("sous la lettre, Plus affiche les en-têtes bruts de la dernière lettre du fil", async () => {
  const { view } = ouvrir({ fils: [fil("a", 40), fil("duo", 30)] });
  fireEvent.click(await view.findByRole("button", { name: /Lettre duo/ }));
  await view.findByRole("heading", { name: "Lettre duo" });
  fireEvent.click(view.getByRole("button", { name: "Plus" }));
  const menu = view.getByRole("group", { name: "Plus" });
  fireEvent.click(
    within(menu).getByRole("button", { name: "Afficher les en-têtes" }),
  );
  await waitFor(() =>
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContain(
      "/api/v1/messages/duo-2/headers",
    ),
  );
});

it("archive le fil ouvert puis reprend la liste sur la ligne voisine", async () => {
  const { view, ligne, envois, archiver } = ouvrir({
    fils: [fil("a", 40), fil("duo", 30), fil("c", 20), fil("d", 10, false)],
  });
  fireEvent.click(await view.findByRole("button", { name: /Lettre duo/ }));
  await view.findByRole("heading", { name: "Lettre duo" });
  // Le libellé annonce la portée : ce fil réunit deux lettres.
  await archiver("Archiver le fil");
  await view.findByRole("heading", { name: "Réception" });
  expect(window.location.pathname).toBe("/reception");
  expect(lignes()).toEqual(["a", "c", "d"]);
  expect(envois()).toEqual([["archiver", "reception", "duo"]]);
  // La ligne qui suivait le fil archivé reçoit le focus.
  expect(document.activeElement).toBe(ligne("c"));
  expect(view.queryByRole("alert")).toBeNull();

  // Un fil d’une seule lettre s’archive comme un message.
  fireEvent.click(ligne("d"));
  await view.findByRole("heading", { name: "Lettre d" });
  expect(view.queryByRole("button", { name: "Archiver le fil" })).toBeNull();
  await archiver("Archiver le message");
  await view.findByRole("heading", { name: "Réception" });
  await waitFor(() => expect(lignes()).toEqual(["a", "c"]));
  expect(envois()[1]).toEqual(["archiver", "reception", "d"]);
  // « Déjà vus » s’est vidé : la dernière ligne de « Nouveaux » reprend le focus.
  expect(document.activeElement).toBe(ligne("c"));
});

it("ramène en Réception un fil refusé depuis sa lecture et le propose à la reprise", async () => {
  const { view, serveur, avatar, archiver } = ouvrir({
    fils: [fil("a", 40), fil("b", 30)],
  });
  serveur.refus = ["b"];
  fireEvent.click(await view.findByRole("button", { name: /Lettre b/ }));
  await view.findByRole("heading", { name: "Lettre b" });
  await archiver("Archiver le message");
  await view.findByRole("heading", { name: "Réception" });
  expect((await view.findByRole("alert")).textContent).toBe(
    "Modification non confirmée pour 1 fil.",
  );
  await waitFor(() => expect(lignes()).toEqual(["a", "b"]));
  expect(avatar("b").checked).toBe(true);
  expect(avatar("a").checked).toBe(false);
});

it("archive dans la vue d’origine du fil et retombe sur Réception après un lien direct", async () => {
  const flux = ouvrir({ fils: [fil("b", 30)], route: "/flux" });
  fireEvent.click(await flux.view.findByRole("button", { name: /Lettre b/ }));
  await flux.view.findByRole("heading", { name: "Lettre b" });
  await flux.archiver("Archiver le message");
  await flux.view.findByRole("heading", { name: "Flux" });
  expect(flux.envois()).toEqual([["archiver", "flux", "b"]]);
  flux.view.unmount();

  // Le lien direct crée une entrée. Le fil archivé doit céder sa place à la liste.
  history.pushState(null, "", "/fil/b");
  const longueur = history.length;
  const direct = ouvrir({
    fils: [fil("a", 40), fil("b", 30)],
    route: "/fil/b",
  });
  await direct.view.findByRole("heading", { name: "Lettre b" });
  await direct.archiver("Archiver le message");
  await direct.view.findByRole("heading", { name: "Réception" });
  expect(window.location.pathname).toBe("/reception");
  expect(history.length).toBe(longueur);
  expect(direct.envois()).toEqual([["archiver", "reception", "b"]]);
  await waitFor(() => expect(lignes()).toEqual(["a"]));
  direct.view.unmount();

  // Ouvert depuis le dossier des archives, le fil n’a plus à être archivé.
  const classe = ouvrir({ fils: [fil("b", 30)], route: "/dossier/7" });
  fireEvent.click(await classe.view.findByRole("button", { name: /Lettre b/ }));
  await classe.view.findByRole("heading", { name: "Lettre b" });
  await classe.view.findAllByRole("button", { name: /Répondre/ });
  expect(
    classe.view.queryByRole("button", { name: "Archiver le message" }),
  ).toBeNull();
});

it("ouvre le fil suivant après l’archivage quand la lecture en série est active", async () => {
  const { view, ligne, envois, archiver } = ouvrir({
    fils: [fil("a", 40), fil("b", 30), fil("c", 20)],
    serie: true,
  });
  fireEvent.click(await view.findByRole("button", { name: /Lettre b/ }));
  await view.findByRole("heading", { name: "Lettre b" });
  await archiver("Archiver le message");
  // Le fil qui suivait dans la liste s’ouvre à la place du fil archivé.
  await view.findByRole("heading", { name: "Lettre c" });
  expect(window.location.pathname).toBe("/fil/c");
  // Il a pris la place du fil archivé : le retour mène à la liste, sur sa ligne.
  fireEvent.click(view.getByRole("button", { name: /Retour/ }));
  await view.findByRole("heading", { name: "Réception" });
  expect(lignes()).toEqual(["a", "c"]);
  expect(document.activeElement).toBe(ligne("c"));

  fireEvent.click(ligne("c"));
  await view.findByRole("heading", { name: "Lettre c" });
  await archiver("Archiver le message");
  await view.findByRole("heading", { name: "Lettre a" });
  expect(window.location.pathname).toBe("/fil/a");
  // Dernier fil de la série : la liste reprend la main, vide.
  await archiver("Archiver le message");
  const titre = await view.findByRole("heading", { name: "Réception" });
  expect(envois()).toEqual([
    ["archiver", "reception", "b"],
    ["archiver", "reception", "c"],
    ["archiver", "reception", "a"],
  ]);
  await waitFor(() => expect(lignes()).toEqual([]));
  expect(document.activeElement).toBe(titre);
});

it("demande le dossier des archives une fois, le retient et archive", async () => {
  const { view, serveur, avatar, envois, archiver } = ouvrir({
    fils: [fil("a", 40), fil("b", 30)],
    dossiers: [inbox, atelier, classement, envoyes],
  });
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.click(avatar("b"));
  const commande = await view.findByRole("button", {
    name: "Archiver la sélection",
  });
  commande.focus();
  await archiver();
  const demande = await view.findByRole("dialog", {
    name: "Dossier des archives",
  });
  // Rien n’est parti : la liste garde ses fils tant que la destination manque.
  expect(lignes()).toEqual(["a", "b"]);
  expect(envois()).toEqual([]);
  const proposes = within(demande)
    .getAllByRole("button")
    .map((bouton) => bouton.textContent);
  expect(proposes).toEqual(["Atelier", "Annuler"]);
  expect(within(demande).queryByRole("alert")).toBeNull();

  // Renoncer ferme la demande et rend le focus à la commande.
  const focus = vi.spyOn(commande, "focus");
  fireEvent.click(within(demande).getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(commande);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  expect(serveur.choix).toEqual([]);
  expect(lignes()).toEqual(["a", "b"]);

  // Un refus du serveur laisse la demande ouverte et l’annonce.
  serveur.choixRefuse = true;
  await archiver();
  const reprise = await view.findByRole("dialog");
  fireEvent.click(within(reprise).getByRole("button", { name: "Atelier" }));
  expect((await within(reprise).findByRole("alert")).textContent).toBe(
    "Ce dossier n’a pas pu être retenu.",
  );
  expect(envois()).toEqual([]);
  serveur.choixRefuse = false;
  fireEvent.click(within(reprise).getByRole("button", { name: "Atelier" }));
  await waitFor(() => expect(lignes()).toEqual(["a"]));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(serveur.choix).toEqual([atelier.id, atelier.id]);
  expect(envois()).toEqual([["archiver", "reception", "b"]]);

  // Le choix est retenu : l’archivage suivant part sans rien demander.
  fireEvent.click(avatar("a"));
  await archiver();
  expect(lignes()).toEqual([]);
  expect(view.queryByRole("dialog")).toBeNull();
  expect(serveur.choix).toHaveLength(2);
});

it("explique qu’aucun dossier ne peut recevoir les archives", async () => {
  const { view, avatar, archiver } = ouvrir({
    fils: [fil("b", 30)],
    dossiers: [inbox, classement, envoyes],
  });
  await view.findByRole("button", { name: /Lettre b/ });
  fireEvent.click(avatar("b"));
  await view.findByRole("button", { name: "Archiver la sélection" });
  await archiver();
  const demande = await view.findByRole("dialog");
  expect(within(demande).getAllByRole("button")).toHaveLength(1);
  expect(demande.textContent).toContain(
    "Aucun dossier personnel ne peut recevoir les archives.",
  );
  // La touche Échap renonce comme le bouton.
  fireEvent(demande, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(lignes()).toEqual(["b"]);
});

const tous = [
  inbox,
  atelier,
  classement,
  envoyes,
  archives,
  corbeille,
  reclames,
];

it("supprime la sélection sans confirmation et ne ramène que le fil refusé", async () => {
  const {
    view,
    serveur,
    avatar,
    envois,
    archiver: lancer,
    retenir,
    commande,
  } = ouvrir({
    fils: [fil("a", 40, false), fil("b", 30), fil("c", 20)],
    dossiers: tous,
  });
  await view.findByRole("button", { name: /Lettre a/ });
  serveur.refus = ["c"];
  const liberer = retenir();
  fireEvent.click(avatar("b"));
  fireEvent.click(avatar("c"));
  await lancer("Supprimer la sélection");
  // Aucune confirmation : les fils partent pour la Corbeille dès le geste.
  expect(view.queryByRole("dialog")).toBeNull();
  expect(lignes()).toEqual(["a"]);
  expect(envois()).toEqual([["corbeille", "reception", "b", "c"]]);
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 1Suppression en attente pour 2 fils.",
  );
  liberer();
  expect((await view.findByRole("alert")).textContent).toBe(
    "Modification non confirmée pour 1 fil.",
  );
  await waitFor(() => expect(lignes()).toEqual(["c", "a"]));
  expect(avatar("c").checked).toBe(true);
  // Hors de la Corbeille, rien ne se restaure ni ne s’efface pour de bon.
  for (const nom of [
    "Restaurer la sélection",
    "Supprimer définitivement",
    "Vider le dossier",
  ])
    expect(commande(nom)).toBeNull();
});

it("restaure depuis la Corbeille et demande un dossier quand l’origine manque", async () => {
  const {
    view,
    serveur,
    avatar,
    envois,
    archiver: lancer,
    retenir,
    commande,
  } = ouvrir({
    fils: [fil("a", 40), { ...fil("b", 30), sans_origine: true }, fil("c", 20)],
    dossiers: tous,
    route: "/dossier/8",
  });
  await view.findByRole("heading", { name: "Corbeille" });
  await view.findByRole("button", { name: /Lettre a/ });
  const liberer = retenir();
  fireEvent.click(avatar("a"));
  await lancer("Restaurer la sélection");
  // Le fil sait où revenir : il part sans rien demander.
  expect(view.queryByRole("dialog")).toBeNull();
  expect(lignes()).toEqual(["b", "c"]);
  expect(envois()).toEqual([["restaurer", "dossier/8", "a"]]);
  expect(serveur.demandes[0].destination).toBeUndefined();
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 2Restauration en attente pour 1 fil.",
  );
  liberer();
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "0 fils sélectionnés sur 2",
    ),
  );
  // Dans la Corbeille, on restaure ou on efface : ni archivage ni seconde suppression.
  fireEvent.click(avatar("b"));
  fireEvent.click(avatar("c"));
  await view.findByRole("button", { name: "Restaurer la sélection" });
  expect(commande("Archiver la sélection")).toBeNull();
  expect(commande("Supprimer la sélection")).toBeNull();

  // Le fil b ne sait pas où revenir : rien ne part avant le choix d’un dossier.
  await lancer("Restaurer la sélection");
  const demande = await view.findByRole("dialog", {
    name: "Dossier de restauration",
  });
  expect(lignes()).toEqual(["b", "c"]);
  expect(envois()).toHaveLength(1);
  // Choisir un dossier ne détruit rien : le focus s’ouvre sur le premier choix.
  const renoncer = within(demande).getByRole("button", { name: "Annuler" });
  expect(renoncer.hasAttribute("autofocus")).toBe(false);
  const proposes = within(demande)
    .getAllByRole("button")
    .map((bouton) => bouton.textContent);
  expect(proposes).toEqual([
    "Réception",
    "Atelier",
    "Envoyés",
    "Archives",
    "Annuler",
  ]);
  fireEvent.click(within(demande).getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(envois()).toHaveLength(1);

  await lancer("Restaurer la sélection");
  const reprise = await view.findByRole("dialog");
  fireEvent.click(within(reprise).getByRole("button", { name: "Atelier" }));
  await waitFor(() => expect(lignes()).toEqual([]));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(serveur.demandes[1]).toMatchObject({
    type: "restaurer",
    vue: "dossier/8",
    cibles: ["b", "c"],
    destination: atelier.id,
  });
});

it("fait confirmer la suppression définitive en citant le dossier et le nombre de fils", async () => {
  const {
    view,
    avatar,
    envois,
    archiver: lancer,
    retenir,
  } = ouvrir({
    fils: [fil("a", 40), fil("b", 30), fil("c", 20)],
    dossiers: tous,
    route: "/dossier/8",
  });
  await view.findByRole("heading", { name: "Corbeille" });
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.click(avatar("a"));
  fireEvent.click(avatar("b"));
  const declencheur = await view.findByRole("button", {
    name: "Supprimer définitivement",
  });
  declencheur.focus();
  await lancer("Supprimer définitivement");
  const confirmation = await view.findByRole("dialog", {
    name: "Supprimer définitivement",
  });
  expect(confirmation.hasAttribute("closedby")).toBe(false);
  expect(confirmation.textContent).toContain(
    "2 fils seront supprimés définitivement du dossier Corbeille.",
  );
  // Avant une action définitive, le focus s’ouvre sur « Annuler ».
  const annuler = within(confirmation).getByRole("button", { name: "Annuler" });
  expect(annuler.hasAttribute("autofocus")).toBe(true);
  expect(lignes()).toEqual(["a", "b", "c"]);
  // Annuler ne supprime rien et rend le focus à la commande.
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Annuler" }),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(declencheur);
  expect(envois()).toEqual([]);
  expect(lignes()).toEqual(["a", "b", "c"]);

  fireEvent.click(avatar("b"));
  await lancer("Supprimer définitivement");
  const seule = await view.findByRole("dialog");
  expect(seule.textContent).toContain(
    "1 fil sera supprimé définitivement du dossier Corbeille.",
  );
  const liberer = retenir();
  fireEvent.click(
    within(seule).getByRole("button", { name: "Supprimer définitivement" }),
  );
  await waitFor(() => expect(lignes()).toEqual(["b", "c"]));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(envois()).toEqual([["supprimer_definitivement", "dossier/8", "a"]]);
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 2Suppression définitive en attente pour 1 fil.",
  );
  liberer();
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "0 fils sélectionnés sur 2",
    ),
  );
});

it("vide la Corbeille après avoir cité son nom et le nombre de fils", async () => {
  const {
    view,
    serveur,
    envois,
    archiver: lancer,
    retenir,
    commande,
  } = ouvrir({
    fils: [fil("a", 40), fil("b", 30)],
    dossiers: tous,
    route: "/dossier/8",
  });
  // Dix autres fils attendent au-delà de la page affichée.
  serveur.horsPage = 10;
  const titre = await view.findByRole("heading", { name: "Corbeille" });
  const confirmer = async () => {
    await lancer("Vider le dossier");
    const confirmation = await view.findByRole("dialog", {
      name: "Vider le dossier",
    });
    expect(confirmation.textContent).toContain(
      "12 fils seront supprimés définitivement du dossier Corbeille.",
    );
    return confirmation;
  };
  // La touche Échap renonce : rien n’est supprimé.
  fireEvent(await confirmer(), new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(envois()).toEqual([]);
  expect(lignes()).toEqual(["a", "b"]);

  // La messagerie refuse : la liste revient et le refus s’annonce.
  serveur.refus = ["dossier/8"];
  const refusee = await confirmer();
  fireEvent.click(
    within(refusee).getByRole("button", { name: "Vider le dossier" }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    "Le dossier n’a pas été entièrement vidé.",
  );
  await waitFor(() => expect(lignes()).toEqual(["a", "b"]));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(envois()).toEqual([["vider_dossier", "dossier/8", "dossier/8"]]);

  serveur.refus = [];
  const liberer = retenir();
  const acceptee = await confirmer();
  fireEvent.click(
    within(acceptee).getByRole("button", { name: "Vider le dossier" }),
  );
  await waitFor(() => expect(lignes()).toEqual([]));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.getByRole("status").textContent).toBe(
    "Vidage du dossier en attente.",
  );
  // La liste est vide : le focus rejoint son titre et la commande s’efface.
  expect(document.activeElement).toBe(titre);
  expect(commande("Vider le dossier")).toBeNull();
  liberer();
  await waitFor(() => expect(view.getByRole("status").textContent).toBe(""));
  expect(commande("Vider le dossier")).toBeNull();
  expect(envois()).toHaveLength(2);
});

it("propose de vider les Indésirables mais pas un dossier ordinaire", async () => {
  const reclame = ouvrir({
    fils: [fil("a", 40)],
    dossiers: tous,
    route: "/dossier/10",
  });
  await reclame.view.findByRole("heading", { name: "Indésirables" });
  // La confirmation cite le dossier sous le nom que lui donne le menu.
  await reclame.archiver("Vider le dossier");
  const confirmation = await reclame.view.findByRole("dialog", {
    name: "Vider le dossier",
  });
  expect(confirmation.textContent).toContain(
    "1 fil sera supprimé définitivement du dossier Indésirables.",
  );
  reclame.view.unmount();
  const classes = ouvrir({
    fils: [fil("a", 40)],
    dossiers: tous,
    route: "/dossier/7",
  });
  await classes.view.findByRole("heading", { name: "Archives" });
  await classes.view.findByRole("button", { name: /Lettre a/ });
  expect(classes.commande("Vider le dossier")).toBeNull();
});

it("supprime ou restaure le fil ouvert selon le dossier d’où il vient", async () => {
  // Depuis Réception, le fil part pour la Corbeille sans confirmation.
  const recus = ouvrir({ fils: [fil("a", 40), fil("b", 30)], dossiers: tous });
  fireEvent.click(await recus.view.findByRole("button", { name: /Lettre b/ }));
  await recus.view.findByRole("heading", { name: "Lettre b" });
  // Sous la lettre, Supprimer est dans le menu Plus.
  fireEvent.click(recus.view.getByRole("button", { name: "Plus" }));
  await recus.archiver("Supprimer le message");
  await recus.view.findByRole("heading", { name: "Réception" });
  expect(recus.envois()).toEqual([["corbeille", "reception", "b"]]);
  expect(lignes()).toEqual(["a"]);
  recus.view.unmount();

  // Depuis la Corbeille, il se restaure, ou s’efface après confirmation.
  const jetes = ouvrir({
    fils: [fil("duo", 40), fil("b", 30)],
    dossiers: tous,
    route: "/dossier/8",
  });
  fireEvent.click(
    await jetes.view.findByRole("button", { name: /Lettre duo/ }),
  );
  await jetes.view.findByRole("heading", { name: "Lettre duo" });
  await jetes.view.findByRole("button", { name: "Restaurer le fil" });
  expect(jetes.commande("Archiver le fil")).toBeNull();
  expect(jetes.commande("Supprimer le fil")).toBeNull();
  // Dans la Corbeille, E n’archive pas, et Plus ne propose pas d’y jeter le fil.
  fireEvent.keyDown(document.body, { key: "e" });
  fireEvent.click(jetes.view.getByRole("button", { name: "Plus" }));
  const plus = jetes.view.getByRole("group", { name: "Plus" });
  expect(within(plus).queryByRole("button", { name: "Classer…" })).toBeNull();
  within(plus).getByRole("button", { name: "Copier" });
  expect(fireEvent.keyDown(plus, { key: "t" })).toBe(true);
  expect(
    within(plus).queryByRole("button", { name: "Supprimer le fil" }),
  ).toBeNull();
  fireEvent.click(jetes.view.getByRole("button", { name: "Plus" }));
  await jetes.archiver("Restaurer le fil");
  await jetes.view.findByRole("heading", { name: "Corbeille" });
  expect(jetes.envois()).toEqual([["restaurer", "dossier/8", "duo"]]);

  fireEvent.click(jetes.ligne("b"));
  await jetes.view.findByRole("heading", { name: "Lettre b" });
  await jetes.view.findByRole("button", { name: "Restaurer le message" });
  await jetes.archiver("Supprimer définitivement");
  const confirmation = await jetes.view.findByRole("dialog");
  expect(confirmation.textContent).toContain(
    "1 fil sera supprimé définitivement du dossier Corbeille.",
  );
  fireEvent.click(
    within(confirmation).getByRole("button", {
      name: "Supprimer définitivement",
    }),
  );
  await jetes.view.findByRole("heading", { name: "Corbeille" });
  expect(jetes.envois()[1]).toEqual([
    "supprimer_definitivement",
    "dossier/8",
    "b",
  ]);
  await waitFor(() => expect(lignes()).toEqual([]));
});

it("déplace puis copie la sélection par le menu Plus et son sélecteur de dossiers", async () => {
  const {
    view,
    serveur,
    avatar,
    archiver: lancer,
    retenir,
    commande,
  } = ouvrir({
    fils: [fil("a", 40), fil("b", 30), fil("c", 20)],
    dossiers: tous,
  });
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.click(avatar("b"));
  const plus = await view.findByRole("button", { name: "Plus" });
  // « Plus » se déplie sur Déplacer et Copier, puis se replie.
  expect(plus.getAttribute("aria-expanded")).toBe("false");
  expect(commande("Déplacer")).toBeNull();
  fireEvent.click(plus);
  await view.findByRole("button", { name: "Copier" });
  expect(plus.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(plus);
  await waitFor(() => expect(commande("Copier")).toBeNull());
  fireEvent.click(plus);
  await lancer("Déplacer");
  const selecteur = await view.findByRole("dialog", { name: "Déplacer 1 fil" });
  expect(commande("Copier")).toBeNull();
  // Depuis Réception : les dossiers ouvrables du compte, sauf la boîte de réception.
  const proposes = () =>
    within(selecteur)
      .getAllByRole("button")
      .map((bouton) => bouton.textContent);
  expect(proposes()).toEqual([
    "Atelier",
    "Envoyés",
    "Archives",
    "Corbeille",
    "Indésirables",
    "Annuler",
  ]);
  expect(within(selecteur).queryByRole("alert")).toBeNull();
  // Le filtre ignore la casse et les accents.
  const filtre = within(selecteur).getByRole("searchbox", {
    name: "Filtrer les dossiers",
  });
  fireEvent.input(filtre, { target: { value: " ENVOYES" } });
  await waitFor(() => expect(proposes()).toEqual(["Envoyés", "Annuler"]));
  // Il porte sur le nom affiché, pas sur celui que la messagerie donne au dossier.
  fireEvent.input(filtre, { target: { value: "corbeille" } });
  await waitFor(() => expect(proposes()).toEqual(["Corbeille", "Annuler"]));
  fireEvent.input(filtre, { target: { value: "zzz" } });
  await within(selecteur).findByText("Aucun dossier ne correspond.");
  expect(proposes()).toEqual(["Annuler"]);
  fireEvent.input(filtre, { target: { value: "" } });
  const liberer = retenir();
  fireEvent.click(
    await within(selecteur).findByRole("button", { name: "Atelier" }),
  );
  // Le fil quitte la liste dès le choix du dossier.
  expect(lignes()).toEqual(["a", "c"]);
  expect(view.queryByRole("dialog")).toBeNull();
  expect(serveur.demandes[0]).toMatchObject({
    type: "deplacer",
    vue: "reception",
    cibles: ["b"],
    destination: atelier.id,
  });
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 2Déplacement en attente pour 1 fil.",
  );
  liberer();
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "0 fils sélectionnés sur 2",
    ),
  );

  fireEvent.click(avatar("a"));
  fireEvent.click(avatar("c"));
  await lancer("Plus");
  await lancer("Copier");
  const copie = await view.findByRole("dialog", { name: "Copier 2 fils" });
  const relacher = retenir();
  fireEvent.click(within(copie).getByRole("button", { name: "Archives" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(serveur.demandes[1]).toMatchObject({
    type: "copier",
    vue: "reception",
    cibles: ["a", "c"],
    destination: archives.id,
  });
  // Les fils copiés restent dans leur liste, toujours cochés.
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "2 fils sélectionnés sur 2Copie en attente pour 2 fils.",
    ),
  );
  expect(lignes()).toEqual(["a", "c"]);
  relacher();
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "2 fils sélectionnés sur 2",
    ),
  );
  expect(avatar("a").checked).toBe(true);
  expect(view.queryByRole("alert")).toBeNull();
});

it("redemande un dossier quand celui du déplacement a disparu entre-temps", async () => {
  const {
    view,
    serveur,
    avatar,
    archiver: lancer,
  } = ouvrir({
    fils: [fil("a", 40), fil("b", 30)],
    dossiers: tous,
  });
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.click(avatar("a"));
  fireEvent.click(avatar("b"));
  await lancer("Plus");
  await lancer("Déplacer");
  const selecteur = await view.findByRole("dialog", {
    name: "Déplacer 2 fils",
  });
  // Le dossier disparaît de la messagerie : le serveur refuse le fil b.
  serveur.refus = ["b"];
  serveur.dossiers = tous.filter((dossier) => dossier !== atelier);
  fireEvent.click(within(selecteur).getByRole("button", { name: "Atelier" }));
  expect(view.queryByRole("dialog")).toBeNull();
  const reprise = await view.findByRole("dialog", { name: "Déplacer 1 fil" });
  expect(within(reprise).getByRole("alert").textContent).toBe(
    "Ce dossier n’existe plus. Choisissez une autre destination.",
  );
  expect(within(reprise).queryByRole("button", { name: "Atelier" })).toBeNull();
  await waitFor(() => expect(lignes()).toEqual(["b"]));
  serveur.refus = [];
  fireEvent.click(within(reprise).getByRole("button", { name: "Archives" }));
  await waitFor(() => expect(lignes()).toEqual([]));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(
    serveur.demandes.map(({ cibles, destination }) => [destination, ...cibles]),
  ).toEqual([
    [atelier.id, "a", "b"],
    [archives.id, "b"],
  ]);
});

it("copie le fil ouvert sans le quitter et le déplace en revenant à la liste", async () => {
  const {
    view,
    envois,
    archiver: lancer,
  } = ouvrir({
    fils: [fil("a", 40), fil("b", 30)],
    dossiers: tous,
  });
  fireEvent.click(await view.findByRole("button", { name: /Lettre b/ }));
  await view.findByRole("heading", { name: "Lettre b" });
  await lancer("Plus");
  await lancer("Copier");
  const copie = await view.findByRole("dialog", { name: "Copier 1 fil" });
  fireEvent.click(within(copie).getByRole("button", { name: "Atelier" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  // Le fil copié reste ouvert.
  expect(window.location.pathname).toBe("/fil/b");
  expect(view.getByRole("heading", { name: "Lettre b" })).toBeTruthy();
  await lancer("Plus");
  await lancer("Déplacer");
  const deplacement = await view.findByRole("dialog", {
    name: "Déplacer 1 fil",
  });
  fireEvent.click(
    within(deplacement).getByRole("button", { name: "Archives" }),
  );
  await view.findByRole("heading", { name: "Réception" });
  expect(envois()).toEqual([
    ["copier", "reception", "b"],
    ["deplacer", "reception", "b"],
  ]);
  await waitFor(() => expect(lignes()).toEqual(["a"]));
});

it("glisse une ligne ou la sélection vers un dossier, avec Ctrl ou Cmd pour copier", async () => {
  const { view, serveur, ligne, avatar } = ouvrir({
    fils: [fil("a", 40), fil("b", 30), fil("c", 20)],
    dossiers: tous,
  });
  await view.findByRole("button", { name: /Lettre a/ });
  const rangee = (id: string) => ligne(id).parentElement as HTMLElement;
  const depot = () =>
    view.queryByRole("complementary", { name: "Déposer dans un dossier" });
  const transfert = { effectAllowed: "none" };
  const avec = (touches: object) => (evenement: Event) =>
    Object.assign(evenement, touches);
  expect(depot()).toBeNull();
  // Le glisser précède ici tout autre geste : la zone charge elle-même les dossiers.
  fireEvent.dragStart(rangee("a"), { dataTransfer: transfert });
  expect(transfert.effectAllowed).toBe("copyMove");
  const zone = await view.findByRole("complementary", {
    name: "Déposer dans un dossier",
  });
  await within(zone).findByText("Atelier");
  const annonce = () => within(zone).getByRole("status").textContent;
  const cible = (nom: string) => within(zone).getByText(nom);
  expect(annonce()).toBe(
    "Déposez sur un dossier. Ctrl ou Cmd copie au lieu de déplacer.",
  );
  expect(
    within(zone)
      .getAllByRole("listitem")
      .map((dossier) => dossier.textContent),
  ).toEqual(["Atelier", "Envoyés", "Archives", "Corbeille", "Indésirables"]);
  // Le survol autorise le dépôt et annonce ce qu’il fera.
  const survol = createEvent.dragOver(cible("Atelier"));
  fireEvent(cible("Atelier"), survol);
  expect(survol.defaultPrevented).toBe(true);
  await waitFor(() => expect(annonce()).toBe("Déplacer vers Atelier"));
  expect(cible("Atelier").dataset.vise).toBe("oui");
  expect(cible("Archives").dataset.vise).toBeUndefined();
  fireEvent(
    cible("Atelier"),
    avec({ ctrlKey: true })(createEvent.dragOver(cible("Atelier"))),
  );
  await waitFor(() => expect(annonce()).toBe("Copier vers Atelier"));
  fireEvent.dragLeave(cible("Atelier"));
  await waitFor(() => expect(annonce()).toContain("Déposez sur un dossier."));
  // Un dossier à rôle s’annonce sous le nom que lui donne le menu.
  fireEvent.dragOver(cible("Corbeille"));
  await waitFor(() => expect(annonce()).toBe("Déplacer vers Corbeille"));
  fireEvent.dragLeave(cible("Corbeille"));
  await waitFor(() => expect(annonce()).toContain("Déposez sur un dossier."));
  expect(cible("Atelier").dataset.vise).toBeUndefined();
  const lacher = createEvent.drop(cible("Atelier"));
  fireEvent(cible("Atelier"), lacher);
  expect(lacher.defaultPrevented).toBe(true);
  await waitFor(() => expect(lignes()).toEqual(["b", "c"]));
  expect(serveur.demandes[0]).toMatchObject({
    type: "deplacer",
    vue: "reception",
    cibles: ["a"],
    destination: atelier.id,
  });
  await waitFor(() => expect(depot()).toBeNull());

  // La ligne saisie fait partie de la sélection : tout le lot suit. Cmd demande une copie.
  fireEvent.click(avatar("b"));
  fireEvent.click(avatar("c"));
  await view.findByText("2 fils sélectionnés sur 2");
  fireEvent.dragStart(rangee("b"), { dataTransfer: transfert });
  const seconde = await view.findByRole("complementary");
  const archivesVisees = within(seconde).getByText("Archives");
  fireEvent(
    archivesVisees,
    avec({ metaKey: true })(createEvent.drop(archivesVisees)),
  );
  await waitFor(() => expect(serveur.demandes).toHaveLength(2));
  expect(serveur.demandes[1]).toMatchObject({
    type: "copier",
    vue: "reception",
    cibles: ["b", "c"],
    destination: archives.id,
  });
  expect(lignes()).toEqual(["b", "c"]);
  await waitFor(() => expect(depot()).toBeNull());

  // Un glisser abandonné referme le sélecteur sans rien envoyer.
  fireEvent.dragStart(rangee("c"), { dataTransfer: transfert });
  await view.findByRole("complementary");
  fireEvent.dragEnd(rangee("c"));
  await waitFor(() => expect(depot()).toBeNull());
  expect(serveur.demandes).toHaveLength(2);
});

it("déplace la sélection vers les Indésirables depuis le groupe Plus, sous ce seul libellé", async () => {
  const { view, serveur, avatar, envois, commande, retenir } = ouvrir({
    fils: [fil("a", 40), fil("b", 30), fil("c", 20)],
    dossiers: tous,
  });
  await view.findByRole("button", { name: /Lettre a/ });
  const liberer = retenir();
  fireEvent.click(avatar("a"));
  fireEvent.click(avatar("b"));
  const plus = await view.findByRole("button", { name: "Plus" });
  // La commande reste repliée tant que « Plus » ne l’a pas dépliée.
  expect(commande("Déplacer vers Indésirables")).toBeNull();
  fireEvent.click(plus);
  fireEvent.click(
    await view.findByRole("button", { name: "Déplacer vers Indésirables" }),
  );
  // Les fils partent avant la réponse, sans confirmation ni choix de dossier.
  expect(lignes()).toEqual(["c"]);
  expect(envois()).toEqual([["vers_indesirables", "reception", "a", "b"]]);
  expect(serveur.demandes[0].destination).toBeUndefined();
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 1Déplacement vers Indésirables en attente pour 2 fils.",
  );
  // Ce simple déplacement ne se présente jamais comme un signalement au fournisseur.
  expect(view.queryByText(/Signaler/)).toBeNull();
  liberer();
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "0 fils sélectionnés sur 1",
    ),
  );
  expect(view.queryByRole("alert")).toBeNull();
});

it("ne propose les Indésirables ni sans dossier annoncé par la messagerie, ni depuis la Corbeille", async () => {
  // Cette messagerie n’annonce que la boîte de réception et les archives.
  const sans = ouvrir({ fils: [fil("a", 40)] });
  await sans.view.findByRole("button", { name: /Lettre a/ });
  fireEvent.click(sans.avatar("a"));
  await sans.archiver("Plus");
  await sans.view.findByRole("button", { name: "Copier" });
  expect(sans.commande("Déplacer vers Indésirables")).toBeNull();
  sans.view.unmount();

  const jetes = ouvrir({
    fils: [fil("a", 40)],
    dossiers: tous,
    route: "/dossier/8",
  });
  await jetes.view.findByRole("heading", { name: "Corbeille" });
  fireEvent.click(jetes.avatar("a"));
  await jetes.view.findByRole("button", { name: "Restaurer la sélection" });
  fireEvent.click(jetes.view.getByRole("button", { name: "Plus" }));
  await jetes.view.findByRole("button", { name: "Copier" });
  expect(jetes.commande("Déplacer vers Indésirables")).toBeNull();
  expect(jetes.commande("Sortir des Indésirables")).toBeNull();
});

it("sort des Indésirables la sélection puis le fil ouvert, sans proposer d’y archiver", async () => {
  const { view, avatar, envois, commande, retenir } = ouvrir({
    fils: [fil("a", 40), fil("b", 30), fil("c", 20)],
    dossiers: tous,
    route: "/dossier/10",
  });
  await view.findByRole("heading", { name: "Indésirables" });
  const liberer = retenir();
  fireEvent.click(avatar("a"));
  fireEvent.click(
    await view.findByRole("button", { name: "Sortir des Indésirables" }),
  );
  // Le fil quitte les Indésirables dès le geste.
  expect(lignes()).toEqual(["b", "c"]);
  expect(envois()).toEqual([["sortir_des_indesirables", "dossier/10", "a"]]);
  expect(view.getByRole("status").textContent).toBe(
    "0 fils sélectionnés sur 2Sortie des Indésirables en attente pour 1 fil.",
  );
  liberer();
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "0 fils sélectionnés sur 2",
    ),
  );

  // Dans ce dossier, on supprime ou on range ailleurs, mais on n’archive pas.
  fireEvent.click(avatar("b"));
  await view.findByRole("button", { name: "Supprimer la sélection" });
  expect(commande("Archiver la sélection")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Plus" }));
  await view.findByRole("button", { name: "Déplacer" });
  expect(commande("Déplacer vers Indésirables")).toBeNull();
  fireEvent.click(avatar("b"));

  // Depuis sa lecture, le fil sort de la même façon et la liste reprend.
  fireEvent.click(view.getByRole("button", { name: /Lettre c/ }));
  await view.findByRole("heading", { name: "Lettre c" });
  expect(commande("Archiver le message")).toBeNull();
  fireEvent.click(
    await view.findByRole("button", { name: "Sortir des Indésirables" }),
  );
  await view.findByRole("heading", { name: "Indésirables" });
  expect(envois()[1]).toEqual(["sortir_des_indesirables", "dossier/10", "c"]);
  await waitFor(() => expect(lignes()).toEqual(["b"]));
});

it("déplace le fil ouvert vers les Indésirables et revient à la liste", async () => {
  const {
    view,
    envois,
    archiver: lancer,
  } = ouvrir({ fils: [fil("a", 40), fil("b", 30)], dossiers: tous });
  fireEvent.click(await view.findByRole("button", { name: /Lettre b/ }));
  await view.findByRole("heading", { name: "Lettre b" });
  await lancer("Plus");
  await lancer("Déplacer vers Indésirables");
  await view.findByRole("heading", { name: "Réception" });
  expect(envois()).toEqual([["vers_indesirables", "reception", "b"]]);
  await waitFor(() => expect(lignes()).toEqual(["a"]));
});

it("ouvre les Favoris depuis le menu et y lance les actions dans cette vue", async () => {
  const { view, avatar, envois } = ouvrir({
    fils: [{ ...fil("a", 40), etoile: true }, fil("b", 30), fil("c", 20)],
    dossiers: tous,
  });
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.keyDown(window, { key: "h" });
  const menu = await view.findByRole("dialog", { name: "Menu" });
  await within(menu).findByRole("link", { name: "Atelier" });
  // Les favoris suivent les dossiers à rôle, devant les dossiers personnels.
  const titres = within(menu)
    .getAllByLabelText(/./, { selector: "a,button" })
    .map((entree) => entree.getAttribute("aria-label"));
  expect(titres.slice(titres.indexOf("Brouillons"))).toEqual([
    "Brouillons",
    "Envois",
    "Clips",
    "Envoyés",
    "Archives",
    "Indésirables",
    "Corbeille",
    "Favoris",
    "Nouveaux expéditeurs",
    "Historique du tri",
    "Règles",
    "Recyclage",
    "Atelier",
    "Classement",
  ]);
  fireEvent.click(within(menu).getByRole("link", { name: "Favoris" }));
  await view.findByRole("heading", { name: "Favoris" });
  expect(window.location.pathname).toBe("/favoris");
  expect(view.queryByRole("dialog")).toBeNull();
  // Le tri des nouveaux expéditeurs ne s’annonce qu’en Réception.
  expect(
    view.queryByRole("button", { name: /Nouveaux expéditeurs/ }),
  ).toBeNull();
  await view.findByRole("button", { name: /Lettre a/ });

  // L’étoile retirée vise les lettres de cette vue. Confirmée, elle en fait sortir le fil.
  fireEvent.click(view.getAllByRole("button", { name: "Étoile" })[0]);
  await waitFor(() => expect(lignes()).toEqual(["b", "c"]));
  expect(envois()).toEqual([["sans_etoile", "favoris", "a"]]);
  fireEvent.click(avatar("b"));
  fireEvent.click(
    await view.findByRole("button", { name: "Supprimer la sélection" }),
  );
  expect(lignes()).toEqual(["c"]);
  expect(envois()[1]).toEqual(["corbeille", "favoris", "b"]);
  // Le fil ouvert depuis les Favoris garde cette vue pour origine.
  fireEvent.click(view.getByRole("button", { name: /Lettre c/ }));
  await view.findByRole("heading", { name: "Lettre c" });
  fireEvent.click(view.getByRole("button", { name: "Plus" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Supprimer le message" }),
  );
  await view.findByRole("heading", { name: "Favoris" });
  expect(envois()[2]).toEqual(["corbeille", "favoris", "c"]);
});
