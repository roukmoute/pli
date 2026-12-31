import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import reception from "../../tests/reception-vide.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import { choisirAppareil, effacerAppareil } from "../sync/cache";
import { type Contenu, creerLectures, type Entete } from "../sync/lecture";
import * as onglet from "../sync/onglet";
import { Message } from "./Message";

// Midi le 1er janvier 2025 à l’heure locale : la date affichée ne dépend pas du fuseau.
const MIDI = new Date(2025, 0, 1, 12).getTime() / 1000;

function entete(
  id: string,
  nom: string | null,
  objet: string,
  non_lu = false,
): Entete {
  return {
    id,
    nom,
    objet,
    adresse: `${nom?.toLowerCase()}@recette.test`,
    date: MIDI,
    destinataires: {},
    non_lu,
  };
}
const plan = "1/plan",
  lettre = "2/jardin";
const lea = entete("2", "Léa", "Plan revu", true);
lea.destinataires = {
  to: [
    { name: "Zoé", address: "zoe@recette.test" },
    { name: "Doublon", address: lea.adresse as string },
  ],
  cc: [{ name: null, address: "copie@recette.test" }],
};
function corps(texte: string, extra: Partial<Contenu> = {}) {
  return Response.json({
    etat: "disponible",
    version: 1,
    contenu: { html: `<p>${texte}</p>`, images: [], pieces: [], ...extra },
  });
}
type Repondre = (
  path: string,
  options?: RequestInit,
) => Promise<Response> | Response;
function afficher(route: string, repondre: Repondre) {
  history.replaceState(null, "", route);
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === "/api/v1/session")
      return Response.json({
        account_id: 3,
        address: "noa@recette.test",
        expires_at: Math.floor(Date.now() / 1000) + 600,
      });
    return repondre(url.replace("/api/v1", ""), options);
  });
  vi.stubGlobal("fetch", fetch);
  return { vue: render(() => <App />), fetch };
}
it("montre le corps et la date de la copie puis remplace les deux à la réponse du serveur", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const fin = Math.ceil(Date.now() / 1000) + 600;
  const disque = await choisirAppareil(
    {
      address: "lea@recette.test",
      account_id: 3,
      expires_at: fin,
      contexte: `1.3.0.${fin}`,
    },
    true,
  );
  if (!disque) throw Error("Le cache du message de test doit être disponible.");
  disque.ecrire("corps", "2", await corps("Corps déjà lu").json());
  const copie = disque.prendre("corps", "2");
  if (!copie) throw Error("Le message de test doit exister.");
  const reseau = reponseRetenue();
  const charger = vi.fn(() => reseau.promise);
  vi.stubGlobal("fetch", charger);
  const lectures = creerLectures(() => {}, disque);
  const vue = render(() => (
    <Message cache={lectures} fil={plan} message={lea} lectureSeule />
  ));
  try {
    const iframe = () =>
      vue.getByTitle("Contenu du message") as HTMLIFrameElement;
    expect(iframe().srcdoc).toContain("Corps déjà lu");
    const date = await vue.findByText(
      new Date(copie.date).toLocaleString("fr"),
    );
    expect(date.getAttribute("datetime")).toBe(
      new Date(copie.date).toISOString(),
    );
    await waitFor(() => expect(charger).toHaveBeenCalledOnce());
    reseau.resolve(corps("Version confirmée"));
    await waitFor(() => expect(iframe().srcdoc).toContain("Version confirmée"));
    expect(vue.container.querySelector("time")).toBeNull();
  } finally {
    vue.unmount();
    await effacerAppareil();
  }
});

it("charge au retour du réseau une lettre jamais ouverte, restée indisponible hors ligne", async () => {
  let enLigne = false;
  const reseau = vi
    .spyOn(navigator, "onLine", "get")
    .mockImplementation(() => enLigne);
  const charger = vi.fn(async () => {
    if (!enLigne) throw new TypeError("Hors ligne");
    return corps("Arrivée à la reconnexion");
  });
  vi.stubGlobal("fetch", charger);
  const vue = render(() => (
    <Message
      cache={creerLectures(() => {})}
      fil={plan}
      message={lea}
      lectureSeule
    />
  ));
  const reconnexion = () => window.dispatchEvent(new Event("online"));
  try {
    await vue.findByText(/Contenu disponible à la reconnexion/);
    expect(charger).toHaveBeenCalledOnce();
    enLigne = true;
    reconnexion();
    await waitFor(() =>
      expect(
        (vue.getByTitle("Contenu du message") as HTMLIFrameElement).srcdoc,
      ).toContain("Arrivée à la reconnexion"),
    );
    reconnexion();
    expect(charger).toHaveBeenCalledTimes(2);
  } finally {
    vue.unmount();
  }
  reconnexion();
  expect(charger).toHaveBeenCalledTimes(2);
  reseau.mockRestore();
});

it("relit d’elle-même, en ligne, une lettre que la messagerie n’a pas livrée", async () => {
  const premiere = reponseRetenue();
  const charger = vi
    .fn()
    .mockReturnValueOnce(premiere.promise)
    .mockImplementation(async () => corps("Livrée au second essai"));
  vi.stubGlobal("fetch", charger);
  const vue = render(() => (
    <Message
      cache={creerLectures(() => {})}
      fil={plan}
      message={lea}
      lectureSeule
    />
  ));
  try {
    // La lecture s’annonce en cours, puis la messagerie se dit injoignable.
    await vue.findByText(/Chargement du message/);
    premiere.resolve(Response.json({ etat: "indisponible" }));
    await vue.findByText(/Contenu disponible à la reconnexion/);
    expect(vue.queryByText(/Chargement du message/)).toBeNull();
    expect(charger).toHaveBeenCalledOnce();
    await waitFor(
      () =>
        expect(
          (vue.getByTitle("Contenu du message") as HTMLIFrameElement).srcdoc,
        ).toContain("Livrée au second essai"),
      { timeout: 2000 },
    );
    expect(charger).toHaveBeenCalledTimes(2);
    expect(vue.queryByText(/Contenu disponible à la reconnexion/)).toBeNull();
  } finally {
    vue.unmount();
  }
});

function rejoindre(route: string) {
  history.pushState(null, "", route);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
const racine = (id: string) => `/fil/${encodeURIComponent(id)}`;
afterEach(() => {
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

// Un échange de trois lettres. Jetée, une lettre change de dossier, donc d’identifiant.
const debut = entete("1-3-2", "Léa", "Premier message");
const milieu = entete("1-3-3", "Jules", "Réponse du milieu");
const fin = entete("1-3-4", "Noa", "Dernière réponse");
for (const lettre of [debut, milieu, fin]) lettre.dossier_corbeille = null;
const jete = (lettre: Entete, id: string) => ({
  ...lettre,
  id,
  dossier_corbeille: 8,
});
const confirmation = (lettre: Entete, etat: "confirme" | "refuse") =>
  Response.json({
    etat: etat === "confirme" ? "confirmee" : "refusee",
    revision: 5,
    resultats: [{ id: lettre.id, etat }],
  });

function echange(
  route: string,
  lettres: () => Entete[],
  operation: (demande: unknown) => Promise<Response> | Response,
  avecIndesirables = false,
) {
  return afficher(route, (chemin, options) => {
    if (chemin.startsWith("/threads/")) return Response.json(lettres());
    if (chemin === "/operations")
      return operation(JSON.parse(String(options?.body)));
    if (chemin.endsWith("/open"))
      return Response.json({ fil: plan, revision: 4, non_lus: {} });
    if (chemin.startsWith("/messages/")) return corps("Échange de test");
    if (chemin === "/folders")
      return Response.json({
        folders: [
          ...(avecIndesirables
            ? [
                {
                  id: 9,
                  path: "Spam",
                  delimiter: "/",
                  role: "junk",
                  hidden: false,
                  selectable: true,
                },
              ]
            : []),
          {
            id: 8,
            path: "Corbeille",
            delimiter: "/",
            role: "trash",
            hidden: false,
            selectable: true,
          },
        ],
      });
    if (chemin === "/views/reception") return Response.json(reception);
    throw Error(chemin);
  });
}

// Le bouton annonce le nom et l’adresse, puis les éventuels destinataires.
function de(nom: string) {
  const expediteur = `${nom} <${nom.toLowerCase()}@recette.test>`;
  return { name: (libelle: string) => libelle.startsWith(expediteur) };
}

// Déplie le menu Plus de la lettre de cet auteur et attend ses commandes.
async function menuDe(vue: ReturnType<typeof render>, auteur: string) {
  const article = (await vue.findByRole("button", de(auteur))).closest(
    "article",
  );
  const menu = article?.querySelector("details");
  if (!article || !menu) throw Error("Menu Plus de la lettre introuvable.");
  menu.open = true;
  fireEvent(menu, new Event("toggle"));
  await within(article).findByRole("button", { name: "Imprimer" });
  return within(article);
}
const jeter = async (vue: ReturnType<typeof render>, auteur: string) =>
  fireEvent.click(
    (await menuDe(vue, auteur)).getByRole("button", {
      name: "Supprimer ce message",
    }),
  );

it("met la seule réponse choisie dans la Corbeille dès le geste et garde le fil ouvert", async () => {
  const demandes: unknown[] = [];
  const reponse = reponseRetenue();
  let jetee = false;
  const { vue, fetch } = echange(
    `${racine(plan)}/message/${milieu.id}`,
    () => (jetee ? [debut, fin, jete(milieu, "8-6-7")] : [debut, milieu, fin]),
    (demande) => {
      demandes.push(demande);
      return reponse.promise;
    },
  );
  await vue.findByRole("heading", { name: fin.objet });
  const longueur = history.length;
  await jeter(vue, "Jules");
  // La lettre quitte le fil sans attendre la messagerie. La suivante prend sa place.
  await waitFor(() =>
    expect(vue.queryByRole("button", de("Jules"))).toBeNull(),
  );
  expect(vue.getAllByRole("article")).toHaveLength(2);
  expect(location.pathname).toBe(`${racine(plan)}/message/${fin.id}`);
  expect(history.length).toBe(longueur);
  expect(document.activeElement).toBe(vue.getByRole("button", de("Noa")));
  // Seule cette lettre est visée, sans vue : son fil reste dans ses listes.
  expect(demandes).toEqual([
    {
      id: expect.any(String),
      type: "corbeille",
      fil: plan,
      cibles: [milieu.id],
    },
  ]);
  expect(vue.container.querySelector("[data-confirmation]")).toBeNull();
  jetee = true;
  reponse.resolve(confirmation(milieu, "confirme"));
  await vue.findByText("Message mis dans la Corbeille");
  // Relu après la confirmation, le fil range la lettre dans la Corbeille.
  await waitFor(() =>
    expect(
      fetch.mock.calls.filter(([c]) => c.endsWith("/threads/1%2Fplan")),
    ).toHaveLength(2),
  );
  await vue.findByRole("button", de("Léa"));
  expect(vue.queryByRole("button", de("Jules"))).toBeNull();
  expect(vue.queryByRole("alert")).toBeNull();
});

it("rend au fil la lettre refusée, le signale, puis la retire au nouvel essai", async () => {
  const reponses = [reponseRetenue(), reponseRetenue()];
  let essai = 0;
  let jetee = false;
  const { vue } = echange(
    racine(plan),
    () => (jetee ? [debut, milieu, jete(fin, "8-6-7")] : [debut, milieu, fin]),
    () => reponses[essai++].promise,
  );
  // Sans lettre dans l’adresse, la dernière est choisie. Au bout du fil, la
  // précédente reçoit le focus et l’adresse ne change pas.
  await jeter(vue, "Noa");
  await waitFor(() => expect(vue.queryByRole("button", de("Noa"))).toBeNull());
  expect(document.activeElement).toBe(vue.getByRole("button", de("Jules")));
  expect(location.pathname).toBe(racine(plan));
  reponses[0].resolve(confirmation(fin, "refuse"));
  expect((await vue.findByRole("alert")).textContent).toBe(
    "La messagerie n’a pas pu mettre ce message dans la Corbeille.",
  );
  await vue.findByRole("button", de("Noa"));
  expect(vue.getAllByRole("article")).toHaveLength(3);
  expect(vue.container.querySelector("[data-confirmation]")).toBeNull();
  // Le nouvel essai efface l’annonce. Confirmé, il retire la lettre.
  await jeter(vue, "Noa");
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  jetee = true;
  reponses[1].resolve(confirmation(fin, "confirme"));
  await waitFor(() => expect(vue.getAllByRole("article")).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(vue.queryByRole("button", de("Noa"))).toBeNull();
  expect(vue.queryByRole("alert")).toBeNull();
});

it("ouvre le lien d’une lettre jetée dans sa Corbeille, avec les seules lettres jetées", async () => {
  const { vue } = echange(
    `${racine(plan)}/message/8-6-7`,
    () => [debut, jete(milieu, "8-6-6"), jete(fin, "8-6-7")],
    () => {
      throw Error("Commande inattendue.");
    },
  );
  await vue.findByRole("heading", { name: fin.objet });
  expect(vue.getAllByRole("article")).toHaveLength(2);
  expect(vue.queryByRole("button", de("Léa"))).toBeNull();
  // Ses commandes sont celles de la Corbeille : rien ne s’y jette une seconde fois.
  expect(
    await vue.findByRole("button", { name: "Restaurer le fil" }),
  ).toBeTruthy();
  const menu = await menuDe(vue, "Noa");
  expect(
    menu.queryByRole("button", { name: "Supprimer ce message" }),
  ).toBeNull();
});

it("lit le fil sans sa lettre jetée et ne propose pas de jeter seule l’unique lettre restante", async () => {
  const { vue } = echange(
    racine(plan),
    () => [debut, jete(fin, "8-6-7")],
    () => {
      throw Error("Commande inattendue.");
    },
  );
  await vue.findByRole("heading", { name: debut.objet });
  expect(vue.getAllByRole("article")).toHaveLength(1);
  // Aucun refus n’est annoncé avant un geste.
  expect(vue.queryByRole("alert")).toBeNull();
  const menu = await menuDe(vue, "Léa");
  expect(
    menu.queryByRole("button", { name: "Supprimer ce message" }),
  ).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Plus" }));
  expect(
    await vue.findByRole("button", { name: "Supprimer le message" }),
  ).toBeTruthy();
});

it("annonce le chargement du fil puis distingue un échec de lecture et une boîte vide", async () => {
  const attente = reponseRetenue();
  let reponse = attente.promise;
  const { vue } = afficher(racine(plan), () => reponse);
  expect(await vue.findByText("Ouverture du fil…")).toBeTruthy();
  attente.resolve(new Response(null, { status: 404 }));
  await vue.findByRole("alert");
  reponse = Promise.resolve(Response.json([]));
  fireEvent.click(vue.getByRole("button", { name: "Réessayer" }));
  await waitFor(() =>
    expect(vue.getByRole("alert").textContent).toContain(
      "Ce fil est indisponible.",
    ),
  );
  expect(vue.queryByTitle("Contenu du message")).toBeNull();
});

it.each([
  { longueur: 180, images: false, hauteur: "court" },
  { longueur: 181, images: false, hauteur: "moyen" },
  { longueur: 540, images: false, hauteur: "moyen" },
  { longueur: 541, images: false, hauteur: "long" },
  { longueur: 50, images: true, hauteur: "long" },
])(
  "adapte la hauteur d’une lettre de $longueur caractères avec images=$images",
  async ({ longueur, images, hauteur }) => {
    const { vue } = afficher(racine(plan), (chemin) =>
      chemin.startsWith("/threads/")
        ? Response.json([entete("3", "Noa", "Cadre")])
        : corps("", {
            html: "a".repeat(longueur),
            images: images
              ? [{ type: "distante", url: "https://exemple.test/photo" }]
              : [],
          }),
    );
    const cadre = await vue.findByTitle("Contenu du message");
    expect(cadre.getAttribute("data-hauteur")).toBe(hauteur);
  },
);

it.each([
  { haut: 10, deplacement: -50 },
  { haut: 60, deplacement: null },
  { haut: 170, deplacement: null },
  { haut: 400, deplacement: 340 },
])(
  "révèle le message ciblé par son lien à la position $haut",
  async ({ haut, deplacement }) => {
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this.tagName === "MAIN"
          ? DOMRect.fromRect({ y: 60, height: 340 })
          : DOMRect.fromRect({ y: haut, height: 40 });
      });
    const scroll = vi.spyOn(Element.prototype, "scrollTop", "set");
    try {
      const { vue } = afficher(`${racine(plan)}/message/1`, (chemin) =>
        chemin.startsWith("/threads/")
          ? Response.json([
              entete("1", "Noa", "Cible"),
              entete("2", "Noa", "Suite"),
            ])
          : corps("Lettre ciblée"),
      );
      await vue.findByTitle("Contenu du message");
      const zone = vue.getByRole("main");
      const ecritures = scroll.mock.calls.flatMap(([v], i) =>
        scroll.mock.contexts[i] === zone ? [v] : [],
      );
      expect(ecritures).toEqual(deplacement === null ? [] : [deplacement]);
    } finally {
      rect.mockRestore();
      scroll.mockRestore();
    }
  },
);

it("garde Flux comme destination de retour d’un permalien et arrête le chargement des images de la carte fermée", async () => {
  let signal: AbortSignal | null | undefined;
  const attente = reponseRetenue();
  const lettres = [
    entete("1", "Noa", "Premier"),
    entete("2", "Léa", "Fil du jardin"),
  ];
  const { vue } = afficher("/flux", (chemin, options) => {
    if (chemin === "/views/flux")
      return Response.json({
        ...reception,
        vue: "flux",
        deja_vus: [
          {
            id: plan,
            objet: "Fil du jardin",
            expediteur: { nom: "Noa" },
            date: 100,
            nombre_messages: 2,
          },
        ],
      });
    if (chemin.startsWith("/threads/")) return Response.json(lettres);
    if (chemin === "/messages/2")
      return corps("", {
        html: '<img src="cid:pli-0">',
        images: [{ type: "integree", partie: 7 }],
      });
    if (chemin === "/messages/1")
      return corps("", {
        html: '<img src="cid:pli-0">',
        images: [{ type: "distante", url: "https://exemple.test/image.png" }],
      });
    if (chemin.endsWith("/images/7")) {
      signal = options?.signal;
      return attente.promise;
    }
    throw Error(chemin);
  });
  fireEvent.click(await vue.findByRole("button", { name: /Fil du jardin/ }));
  await waitFor(() => expect(signal?.aborted).toBe(false));
  expect(vue.queryByRole("button", { name: /Afficher les images/ })).toBeNull();
  expect(vue.queryByText(/La messagerie n’a pas confirmé/)).toBeNull();
  fireEvent.click(vue.getByRole("button", de("Léa")));
  await waitFor(() => expect(signal?.aborted).toBe(true));
  attente.resolve(new Response(null, { status: 404 }));
  const longueur = history.length;
  const liens = vue
    .getAllByRole("article")
    .map((el) => within(el).getByRole("link", { name: /2025/ }));
  fireEvent.click(liens[0]);
  await vue.findByRole("button", { name: /Afficher les images/ });
  expect(location.pathname).toBe(`${racine(plan)}/message/1`);
  expect(history.length).toBe(longueur);
  fireEvent.click(vue.getByRole("button", { name: /Retour/ }));
  await vue.findByRole("heading", { name: "Flux" });
  expect(document.activeElement?.getAttribute("data-fil")).toBe(plan);
});

it("empile les messages, garde les citations et limite les images distantes au message ouvert", async () => {
  const ancien = { ...entete("1", null, "Premier plan"), adresse: null };
  const { vue, fetch } = afficher(racine(plan), (chemin, options) => {
    if (chemin === "/threads/1%2Fplan") return Response.json([ancien, lea]);
    if (chemin === "/messages/1") return corps("Premier courrier");
    if (chemin === "/messages/2/open") {
      expect(options?.method).toBe("POST");
      return Response.json({ fil: plan, revision: 5, non_lus: {} });
    }
    if (chemin === "/messages/2/images/7")
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      });
    if (chemin === "/messages/2/images/8")
      return new Response(null, { status: 404 });
    if (chemin === "/messages/2/remote-images/1" && options?.method === "POST")
      return new Response(new Uint8Array([4, 5, 6]), {
        headers: { "content-type": "image/png" },
      });
    if (chemin === "/messages/2")
      return corps("", {
        html: '<blockquote>Été à 京都</blockquote><img src="cid:pli-0"><img src="cid:pli-1"><img src="cid:pli-2"><img src="cid:pli-3" width="1" height="1">',
        images: [
          { type: "integree", partie: 7 },
          { type: "distante", url: "https://images.recette.test/jardin" },
          { type: "integree", partie: 8 },
          { type: "distante", url: "https://spgo.io/q/fictif" },
        ],
        pieces: [
          { nom: "reçu.pdf", mime: "application/pdf", taille: 142 },
          { nom: null, mime: "text/plain", taille: 3 },
        ],
      });
    throw Error(chemin);
  });
  await vue.findByRole("heading", { name: "Plan revu" });
  await vue.findByText(/Léa, Zoé, copie@recette.test/);
  const cartes = vue.getAllByRole("article");
  expect(
    within(cartes[0])
      .getByRole("button", { name: "Expéditeur inconnu" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(
    within(cartes[1])
      .getByRole("button", de("Léa"))
      .getAttribute("aria-expanded"),
  ).toBe("true");
  const heure = cartes[1].querySelector("time") as HTMLTimeElement;
  expect(heure.dateTime).toBe(new Date(MIDI * 1000).toISOString());
  expect(heure.textContent).toBe("1 janv. 2025, 12:00");
  const iframe = () =>
    vue.getByTitle("Contenu du message") as HTMLIFrameElement;
  await waitFor(() =>
    expect(iframe().srcdoc).toContain("data:image/png;base64,AQID"),
  );
  expect(iframe().getAttribute("sandbox")).toBe("allow-same-origin");
  expect(iframe().srcdoc).toContain("<blockquote>Été à 京都</blockquote>");
  expect(iframe().srcdoc).not.toContain("https://images");
  expect(iframe().srcdoc).toContain("img-src data:;");
  expect(vue.getByText("reçu.pdf")).toBeTruthy();
  expect(vue.getByText("Pièce jointe")).toBeTruthy();
  const protection = await vue.findByRole("button", {
    name: /Traceur espion bloqué dans ce fil/,
  });
  expect(
    within(cartes[1]).getByTitle("Traceur bloqué dans ce message"),
  ).toBeDefined();
  fireEvent.click(
    vue.getByRole("button", { name: /Afficher les images distantes/ }),
  );
  await waitFor(() =>
    expect(iframe().srcdoc).toContain('src="data:image/png;base64,BAUG"'),
  );
  expect(vue.queryByRole("button", { name: /Afficher les images/ })).toBeNull();
  expect(iframe().srcdoc).not.toContain("https://images");
  expect(iframe().srcdoc).not.toContain("spgo.io");
  expect(
    fetch.mock.calls.filter(([url]) => String(url).includes("remote-images")),
  ).toHaveLength(1);
  expect(protection.isConnected).toBe(true);
  expect(iframe().srcdoc).toContain("img-src data:;");
  const actuelle = within(cartes[1]).getByRole("button", de("Léa"));
  fireEvent.click(actuelle);
  await waitFor(() =>
    expect(vue.queryByTitle("Contenu du message")).toBeNull(),
  );
  fireEvent.click(
    within(cartes[0]).getByRole("button", { name: "Expéditeur inconnu" }),
  );
  await waitFor(() => expect(iframe().srcdoc).toContain("Premier courrier"));
  expect(vue.queryByRole("button", { name: /Afficher les images/ })).toBeNull();
  expect(iframe().srcdoc).not.toContain("https://images");
  expect(fetch.mock.calls.filter(([c]) => c.endsWith("/open"))).toHaveLength(1);
});

it("revient immédiatement en Réception et ignore le corps tardif du premier fil", async () => {
  const tardif = reponseRetenue();
  const actualisation = reponseRetenue();
  const fils = [plan, lettre].map((id, i) => ({
    id,
    objet: id,
    expediteur: { nom: "Noa" },
    date: 100 + i,
    non_lu: false,
    nombre_messages: 1,
    extrait: "",
  }));
  let lectures = 0;
  const { vue, fetch } = afficher("/reception", (chemin) => {
    if (chemin === "/views/reception")
      return ++lectures === 1
        ? Response.json({ ...reception, nouveaux: [], deja_vus: fils })
        : actualisation.promise;
    if (chemin === "/threads/1%2Fplan")
      return Response.json([entete("1", "Noa", "Plan ancien")]);
    if (chemin === "/threads/2%2Fjardin")
      return Response.json([entete("2", "Jules", "Jardin actuel")]);
    if (chemin === "/messages/1") return tardif.promise;
    if (chemin === "/messages/2") return corps("Lettre présente");
    throw Error(chemin);
  });
  const initial = await vue.findByRole("button", { name: /1\/plan/ });
  const barre = vue.getByRole("button", { name: "Menu" });
  fireEvent.click(initial);
  await waitFor(() =>
    expect(fetch.mock.calls.some(([c]) => c.endsWith("/messages/1"))).toBe(
      true,
    ),
  );
  fireEvent.click(vue.getByRole("button", { name: /Retour/ }));
  const suivante = await vue.findByRole("button", { name: /2\/jardin/ });
  expect(document.activeElement?.getAttribute("data-fil")).toBe(plan);
  await waitFor(() =>
    expect(
      fetch.mock.calls.filter(([c]) => c.endsWith("/views/reception")),
    ).toHaveLength(2),
  );
  fireEvent.click(suivante);
  await vue.findByRole("heading", { name: "Jardin actuel" });
  const doc = () =>
    (vue.getByTitle("Contenu du message") as HTMLIFrameElement).srcdoc;
  await waitFor(() => expect(doc()).toContain("Lettre présente"));
  tardif.resolve(corps("Lettre dépassée"));
  actualisation.resolve(Response.json(reception));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(doc()).not.toContain("Lettre dépassée");
  expect(vue.getByRole("button", { name: "Menu" })).toBe(barre);
});

it("ouvre une lettre par son lien direct et permet de reprendre une lecture interrompue", async () => {
  let premier = true,
    marquage = true;
  const { vue, fetch } = afficher(`${racine(plan)}/message/1`, (chemin) => {
    if (chemin.startsWith("/threads/"))
      return Response.json([
        {
          ...lea,
          objet: "Ancien",
          id: "1",
          nom: null,
          adresse: "ancien@recette.test",
        },
        entete("2", "Noa", ""),
      ]);
    if (chemin === "/messages/1/open") {
      if (marquage) {
        marquage = false;
        return new Response(null, { status: 503 });
      }
      return Response.json({ fil: plan, revision: 4, non_lus: {} });
    }
    if (chemin === "/messages/1") {
      if (premier) {
        premier = false;
        return Response.json({ etat: "indisponible" });
      }
      return corps("Retrouvé");
    }
    if (chemin === "/views/reception") return Response.json(reception);
    throw Error(chemin);
  });
  await vue.findByRole("heading", { name: "Sans objet" });
  expect(
    await vue.findByRole("button", {
      name: /^ancien@recette\.test\s*À Zoé .*Cc copie@recette\.test$/,
    }),
  ).toBeTruthy();
  const indispo = await vue.findByText(/Contenu disponible à la reconnexion/);
  const annule = await vue.findByText(/La messagerie n’a pas confirmé/);
  fireEvent.click(within(indispo).getByRole("button"));
  fireEvent.click(within(annule).getByRole("button"));
  await waitFor(() =>
    expect(
      (vue.getByTitle("Contenu du message") as HTMLIFrameElement).srcdoc,
    ).toContain("Retrouvé"),
  );
  expect(vue.queryByText(/La messagerie n’a pas confirmé/)).toBeNull();
  rejoindre(`${racine(lettre)}/message/absent`);
  await vue.findByText(/Ce fil est indisponible/);
  expect(fetch.mock.calls.some(([p]) => p.includes("/messages/absent"))).toBe(
    false,
  );
  const length = history.length;
  fireEvent.click(vue.getByRole("button", { name: /Retour/ }));
  await vue.findByRole("heading", { name: "Réception" });
  expect(location.pathname).toBe("/reception");
  expect(history.length).toBe(length);
});

// Fil de quatre lettres lu au clavier : ses préchargements, dans l’ordre.
function lectureAuClavier(
  preparer: (chemin: string) => Promise<Response> | undefined = () => undefined,
) {
  const lettres = [debut, milieu, fin, entete("1-3-5", "Zoé", "Post-scriptum")];
  const prechargees: string[] = [];
  const signaux: AbortSignal[] = [];
  const { vue, fetch } = echange(
    racine(plan),
    () => lettres,
    () => Response.json({}),
  );
  const repondre = fetch.getMockImplementation();
  fetch.mockImplementation(async (url: string, options?: RequestInit) => {
    const [chemin, requete] = url.split("?");
    if (requete === "prechargement=1") {
      prechargees.push(chemin.replace("/api/v1/messages/", ""));
      if (options?.signal) signaux.push(options.signal);
      const retenue = preparer(chemin);
      if (retenue) return retenue;
    }
    return (repondre as typeof fetch)(url, options);
  });
  return { vue, fetch, lettres, prechargees, signaux };
}

it("au clavier, précharge au repos la voisine de la lettre lue sans l’ouvrir, puis la montre sans la redemander", async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  const { vue, fetch, lettres, prechargees } = lectureAuClavier();
  await vue.findByRole("heading", { name: lettres[3].objet });
  // La dernière lettre est montrée : sa voisine est l’avant-dernière.
  await waitFor(() => expect(prechargees).toEqual([fin.id]));
  expect(
    fetch.mock.calls
      .filter(([url]) => url.endsWith("/reopen"))
      .map(([url]) => url),
  ).toEqual([`/api/v1/messages/${lettres[3].id}/reopen`]);
  // L’en-tête qui prend le focus désigne la lettre lue.
  fireEvent.focus(vue.getByRole("button", de("Léa")));
  await waitFor(() => expect(prechargees).toEqual([fin.id, milieu.id]));
  expect(fetch.mock.calls.some(([c]) => c.endsWith("/open"))).toBe(false);
  fireEvent.click(vue.getByRole("button", de("Noa")));
  const carte = vue
    .getByRole("button", de("Noa"))
    .closest("article") as HTMLElement;
  await within(carte).findByTitle("Contenu du message");
  expect(
    fetch.mock.calls.filter(([c]) => c === `/api/v1/messages/${fin.id}`),
  ).toHaveLength(0);
});

it("ne précharge rien au pointeur, en économie de données, ni dans un fil d’une seule lettre", async () => {
  document.dispatchEvent(new Event("pointerdown"));
  const premier = lectureAuClavier();
  await premier.vue.findByRole("heading", { name: premier.lettres[3].objet });
  fireEvent.focus(premier.vue.getByRole("button", de("Léa")));
  await new Promise((fin) => setTimeout(fin, 400));
  expect(premier.prechargees).toEqual([]);
  premier.vue.unmount();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  Object.defineProperty(navigator, "connection", {
    configurable: true,
    value: { saveData: true },
  });
  try {
    const second = lectureAuClavier();
    await second.vue.findByRole("heading", { name: second.lettres[3].objet });
    await new Promise((fin) => setTimeout(fin, 400));
    expect(second.prechargees).toEqual([]);
    second.vue.unmount();
  } finally {
    Reflect.deleteProperty(navigator, "connection");
  }
  const { vue, fetch } = echange(
    racine(lettre),
    () => [lea],
    () => Response.json({}),
  );
  await vue.findByRole("heading", { name: lea.objet });
  await new Promise((fin) => setTimeout(fin, 400));
  expect(fetch.mock.calls.some(([c]) => c.includes("prechargement"))).toBe(
    false,
  );
});

it("abandonne le préchargement en cours quand on quitte le fil", async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  const retenue = reponseRetenue();
  const { vue, lettres, signaux } = lectureAuClavier(() => retenue.promise);
  await vue.findByRole("heading", { name: lettres[3].objet });
  await waitFor(() => expect(signaux).toHaveLength(1));
  expect(signaux[0].aborted).toBe(false);
  rejoindre("/reception");
  await waitFor(() => expect(signaux[0].aborted).toBe(true));
  retenue.resolve(corps("Trop tard"));
});

it("rétablit la boîte de la session qui lit le fil d’un lien profond, sans quitter un fil ouvert depuis une liste", async () => {
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  const essais: (string | null)[] = [];
  function ouvrirLien(etat: unknown) {
    history.replaceState(etat, "", "/fil/f-lea/message/m-1");
    vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
      const boite = new Headers(options?.headers).get("X-Pli-Compte");
      if (url === "/api/v1/session")
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 600,
          plusieurs_boites: true,
        });
      if (url === "/api/v1/accounts")
        return Response.json({
          boites: [
            { id: 3, adresse: "noa@recette.test" },
            { id: 5, adresse: "jean@recette.test" },
            { id: 7, adresse: "lea@recette.test" },
          ],
          gestion: true,
        });
      if (url === "/api/v1/threads/f-lea") {
        essais.push(boite);
        if (boite === "7")
          return Response.json([entete("m-1", "Léa", "Plan du verger")]);
      }
      return Response.json(
        { code: "courrier_introuvable", message: "Absent." },
        { status: 404 },
      );
    });
    return render(() => <App />);
  }
  // Ouvert depuis une liste, un fil absent reste indisponible dans sa boîte.
  const depuisListe = ouvrirLien({ retour: "/reception" });
  await depuisListe.findByText(/Ce fil est indisponible/);
  expect(essais).toEqual(["3"]);
  depuisListe.unmount();
  essais.length = 0;
  // Arrivé par un lien, il est cherché dans les autres boîtes de la session.
  const lien = ouvrirLien(null);
  await waitFor(() =>
    expect(changer).toHaveBeenCalledWith(7, "/fil/f-lea/message/m-1"),
  );
  expect(essais).toEqual(["3", "5", "7"]);
  expect(changer).toHaveBeenCalledTimes(1);
  lien.unmount();
});

it("passe d’un en-tête de message à l’autre aux flèches, sans dépasser le premier ni le dernier", async () => {
  const { vue } = echange(
    racine(plan),
    () => [debut, milieu, fin],
    () => Response.json({}),
  );
  const entete = (nom: string) => vue.getByRole("button", de(nom));
  await vue.findByRole("button", de("Noa"));
  entete("Léa").focus();
  for (const [touche, attendu, deplace] of [
    ["ArrowUp", "Léa", true],
    ["ArrowDown", "Jules", false],
    ["ArrowDown", "Noa", false],
    ["ArrowDown", "Noa", true],
    ["ArrowUp", "Jules", false],
    ["Enter", "Jules", true],
  ] as const) {
    // Une flèche qui ne mène nulle part laisse son effet ordinaire à la touche.
    expect(
      fireEvent.keyDown(document.activeElement as Element, { key: touche }),
    ).toBe(deplace);
    expect(document.activeElement).toBe(entete(attendu));
  }
  // L’en-tête annonce l’état de sa lettre, dépliée ou repliée.
  expect(entete("Noa").getAttribute("aria-expanded")).toBe("true");
  expect(entete("Léa").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(entete("Léa"));
  await waitFor(() =>
    expect(entete("Léa").getAttribute("aria-expanded")).toBe("true"),
  );
});

const versIndesirables = { name: "Déplacer vers Indésirables" };
const classee = { ...milieu, id: "9-3-7", dossier_indesirables: 9 };

it("déplace seulement le message du menu vers les Indésirables et garde les autres à la relecture", async () => {
  const reponse = reponseRetenue();
  const operation = vi.fn(() => reponse.promise);
  let lettres = [debut, milieu, fin];
  const { vue, fetch } = echange(
    `${racine(plan)}/message/${milieu.id}`,
    () => lettres,
    operation,
    true,
  );
  const menu = await menuDe(vue, "Jules");
  fireEvent.click(await menu.findByRole("button", versIndesirables));
  await waitFor(() =>
    expect(vue.queryByRole("button", de("Jules"))).toBeNull(),
  );
  expect(operation).toHaveBeenCalledWith({
    id: expect.any(String),
    type: "vers_indesirables",
    fil: plan,
    cibles: [milieu.id],
  });
  expect(location.pathname).toBe(`${racine(plan)}/message/${fin.id}`);
  lettres = [debut, classee, fin];
  reponse.resolve(confirmation(milieu, "confirme"));
  await waitFor(() =>
    expect(
      fetch.mock.calls.filter(([c]) => c.endsWith("/threads/1%2Fplan")),
    ).toHaveLength(2),
  );
  expect(vue.getAllByRole("article")).toHaveLength(2);
  expect(vue.queryByRole("button", de("Jules"))).toBeNull();
});

it("depuis les Indésirables, isole les lettres du dossier et ne propose pas de les y renvoyer", async () => {
  const { vue } = echange(
    `${racine(plan)}/message/${classee.id}`,
    () => [debut, classee, jete(fin, "8-3-5")],
    vi.fn(),
    true,
  );
  const menu = await menuDe(vue, "Jules");
  expect(vue.getAllByRole("article")).toHaveLength(1);
  expect(menu.queryByRole("button", versIndesirables)).toBeNull();
});

it("sans dossier Indésirables, le menu ne propose pas le déplacement", async () => {
  const { vue } = echange(racine(plan), () => [debut, fin], vi.fn());
  expect(
    (await menuDe(vue, "Noa")).queryByRole("button", versIndesirables),
  ).toBeNull();
});

it.each([true, false])(
  "attend le déplacement du dernier message et respecte la navigation (rester dans le fil = %s)",
  async (rester) => {
    const reponse = reponseRetenue();
    const operation = vi
      .fn()
      .mockReturnValueOnce(confirmation(fin, "refuse"))
      .mockReturnValueOnce(reponse.promise);
    const { vue } = echange(racine(plan), () => [fin], operation, true);
    const classer = async () =>
      fireEvent.click(
        await (await menuDe(vue, "Noa")).findByRole("button", versIndesirables),
      );
    await classer();
    expect((await vue.findByRole("alert")).textContent).toBe(
      "La messagerie n’a pas pu déplacer ce message vers les Indésirables.",
    );
    await classer();
    await waitFor(() => expect(operation).toHaveBeenCalledTimes(2));
    expect(
      (await menuDe(vue, "Noa")).queryByRole("button", versIndesirables),
    ).toBeNull();
    expect(location.pathname).toBe(racine(plan));
    if (!rester) history.replaceState(null, "", "/flux");
    reponse.resolve(confirmation(fin, "confirme"));
    await waitFor(() =>
      expect(location.pathname).toBe(rester ? "/reception" : "/flux"),
    );
  },
);
