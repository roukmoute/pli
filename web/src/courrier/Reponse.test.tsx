import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { preferencesDeTest } from "../../tests/preferences";
import reception from "../../tests/reception-vide.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import type { Brouillon, GenreReponse } from "../sync/brouillons-api";
import type { PreferencesRedaction } from "../sync/identites";
import type { Entete } from "../sync/lecture";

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
// Préférences de rédaction que sert le faux serveur, rétablies avant chaque test.
let preferences: PreferencesRedaction;
// jsdom ne calcule pas le texte affiché d’un élément.
beforeEach(() => {
  preferences = { format: "html", raccourci_envoi: false };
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

const FIL = "1/jardin";
const ROUTE = `/fil/${encodeURIComponent(FIL)}`;
const noa: Entete = {
  id: "1-1-3",
  nom: "Noa",
  objet: "Le jardin",
  adresse: "noa@recette.test",
  date: 1735689600,
  destinataires: {},
  non_lu: false,
};
const lea: Entete = {
  ...noa,
  id: "1-1-4",
  nom: "Léa",
  adresse: "lea@recette.test",
  date: 1735693200,
};
const CITATION =
  "<p><br></p><p>Léa a écrit :</p><blockquote><p>Texte</p></blockquote>";

// Brouillon que le serveur prépare pour une réponse ou un transfert.
function prepare(id: string, message: string, genre: GenreReponse): Brouillon {
  const transfert = genre === "forward";
  return {
    id,
    version: 1,
    identite: "alice@recette.test",
    nom_identite: "",
    format: preferences.format,
    destinataires: {
      to: transfert ? [] : [{ address: "lea@recette.test", name: "Léa" }],
      cc:
        genre === "reply-all"
          ? [{ address: "bob@exemple.test", name: null }]
          : [],
      bcc: [],
    },
    objet: transfert ? "Fwd: Le jardin" : "Re: Le jardin",
    texte: "\n\nLéa a écrit :\n> Texte",
    html: preferences.format === "html" ? CITATION : "",
    modifie: 1764374400,
    depot: "depose",
    en_reponse_a: transfert ? null : "jardin@recette.test",
    references: transfert ? [] : ["jardin@recette.test"],
    origine: { message, fil: FIL, genre },
    pieces_reprises: transfert
      ? [{ partie: 2, nom: "plan.pdf", mime: "application/pdf", taille: 1234 }]
      : [],
    pieces: [],
  };
}

interface Demande {
  methode: string;
  chemin: string;
  corps?: { id?: string; version_attendue?: number; html?: string };
}

function ouvrir(
  route = ROUTE,
  connus: Brouillon[] = [],
  historique: object | null = null,
) {
  window.history.replaceState(historique, "", route);
  const serveur = {
    brouillons: new Map(connus.map((connu) => [connu.id, connu])),
    demandes: [] as Demande[],
    /** Statut HTTP de la prochaine réponse, par méthode. */
    pannes: {} as Record<string, number | undefined>,
    /** Retient les réponses aux écritures tant qu’elle n’est pas tenue. */
    retenue: Promise.resolve(),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const chemin = url.replace("/api/v1", "");
      const methode = init?.method || "GET";
      if (chemin === "/session")
        return Response.json({
          account_id: 3,
          address: "alice@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      if (chemin === "/workflows") return Response.json([]);
      if (chemin === "/accounts")
        return Response.json({
          boites: [{ id: 3, adresse: "alice@recette.test" }],
        });
      if (chemin === "/views/reception") return Response.json(reception);
      if (chemin === "/folders") return Response.json({ folders: [] });
      if (chemin === "/identities")
        return Response.json({
          identites: [
            {
              id: 1,
              nom: "",
              adresse: "alice@recette.test",
              signature: { texte: "", html: "" },
              par_defaut: true,
            },
          ],
        });
      if (chemin === "/compose-preferences") return Response.json(preferences);
      if (chemin === "/templates") return Response.json({ modeles: [] });
      if (chemin === "/kdrive")
        return Response.json({ active: false, liaison: null });
      if (chemin === "/preferences") return Response.json(preferencesDeTest());
      if (chemin === `/threads/${encodeURIComponent(FIL)}`)
        return Response.json(
          [noa, lea].map((m) => ({
            ...m,
            brouillons: Object.fromEntries(
              [...serveur.brouillons.values()].flatMap((b) =>
                b.origine?.message === m.id && b.version > 1
                  ? [[b.origine.genre, b.id]]
                  : [],
              ),
            ),
          })),
        );
      if (chemin.endsWith("/reopen"))
        return Response.json({ fil: FIL, revision: 1, non_lus: {} });
      if (/^\/messages\/[^/]+$/.test(chemin))
        return Response.json({
          etat: "disponible",
          version: 1,
          contenu: { html: "<p>Texte</p>", images: [], pieces: [] },
        });
      const corps = init?.body ? JSON.parse(String(init.body)) : undefined;
      serveur.demandes.push({ methode, chemin, ...(corps && { corps }) });
      await serveur.retenue;
      const statut = serveur.pannes[methode];
      serveur.pannes[methode] = undefined;
      if (statut)
        return Response.json(
          { code: "panne", message: "Panne." },
          { status: statut },
        );
      const preparation = chemin.match(
        /^\/messages\/([^/]+)\/(reply|reply-all|forward)$/,
      );
      if (preparation) {
        const [, message, genre] = preparation;
        const neuf = prepare(corps.id, message, genre as GenreReponse);
        serveur.brouillons.set(neuf.id, neuf);
        return Response.json(neuf);
      }
      if (methode === "POST" && chemin.endsWith("/send"))
        return Response.json(
          { id: corps.operation, etat: "classe" },
          { status: 202 },
        );
      const id = chemin.slice("/drafts/".length);
      const connu = serveur.brouillons.get(id);
      if (methode === "DELETE") {
        serveur.brouillons.delete(id);
        return new Response(null, { status: 204 });
      }
      if (!connu)
        return Response.json(
          { code: "brouillon_introuvable", message: "Introuvable." },
          { status: 404 },
        );
      if (methode === "PUT") {
        const { version_attendue: version, ...contenu } = corps;
        serveur.brouillons.set(id, {
          ...connu,
          ...contenu,
          version: version + 1,
        });
      }
      return Response.json(serveur.brouillons.get(id));
    }),
  );
  const vue = render(() => <App />);
  const ecritures = () =>
    serveur.demandes.filter((demande) => demande.methode !== "GET");
  const rapide = () => vue.findByRole("region", { name: "Réponse rapide" });
  const corps = () => vue.findByRole("textbox", { name: "Contenu du message" });
  return { vue, serveur, ecritures, rapide, corps };
}

it("ouvre un fil sans erreur quand aucune réponse n’est commencée", async () => {
  const erreurs = vi.spyOn(console, "error");
  try {
    const { vue } = ouvrir();
    await vue.findByRole("button", { name: "Répondre" });
    expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBeNull();
    expect(window.history.state?.reponsePli).toBeUndefined();
    expect(erreurs).not.toHaveBeenCalled();
  } finally {
    erreurs.mockRestore();
  }
});

it("au clavier, R répond, et les lettres tapées dans le corps restent du texte", async () => {
  const { vue, rapide, corps } = ouvrir();
  const repondre = await vue.findByRole("button", { name: "Répondre" });
  expect(repondre.getAttribute("aria-keyshortcuts")).toBe("R");
  // Une touche modifiée ou maintenue ne répond pas.
  expect(fireEvent.keyDown(window, { key: "r", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(window, { key: "r", repeat: true })).toBe(true);
  expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBeNull();
  expect(fireEvent.keyDown(window, { key: "R", shiftKey: true })).toBe(false);
  await rapide();
  const zone = await corps();
  await waitFor(() => expect(document.activeElement).toBe(zone));
  // « réunion », puis S, R et M : chaque lettre va au corps, aucun raccourci ne part.
  for (const lettre of [..."réunion", "S", "R", "m", "h", "?", "Escape"])
    expect(fireEvent.keyDown(zone, { key: lettre })).toBe(true);
  expect(vue.queryByRole("searchbox")).toBeNull();
  expect(vue.queryByRole("dialog")).toBeNull();
  expect(vue.getAllByRole("region", { name: "Réponse rapide" })).toHaveLength(
    1,
  );
  expect(location.pathname).toBe(ROUTE);
});

it("au clavier, M déplie les actions du fil, Échap les replie, puis revient à la liste", async () => {
  const { vue } = ouvrir();
  await vue.findByRole("button", { name: "Répondre" });
  const plus = vue.getByRole("button", { name: "Plus" });
  expect(plus.getAttribute("aria-keyshortcuts")).toBe("M");
  expect(fireEvent.keyDown(window, { key: "m" })).toBe(false);
  // Le focus va sur la première tuile du menu.
  const premiere = await vue.findByRole("button", { name: "Transférer" });
  await waitFor(() => expect(document.activeElement).toBe(premiere));
  expect(plus.getAttribute("aria-expanded")).toBe("true");
  const deplacer = vue.getByRole("button", { name: "Déplacer" });
  for (const commande of [premiere, deplacer])
    expect(vue.getByRole("group", { name: "Plus" }).contains(commande)).toBe(
      true,
    );
  // Une autre touche les laisse dépliées.
  expect(fireEvent.keyDown(deplacer, { key: "Tab" })).toBe(true);
  expect(plus.getAttribute("aria-expanded")).toBe("true");
  // Échap replie les actions et rend le focus à « Plus », sans quitter le fil.
  expect(fireEvent.keyDown(deplacer, { key: "Escape" })).toBe(false);
  await waitFor(() =>
    expect(vue.queryByRole("button", { name: "Déplacer" })).toBeNull(),
  );
  expect(document.activeElement).toBe(plus);
  expect(plus.getAttribute("aria-expanded")).toBe("false");
  expect(location.pathname).toBe(ROUTE);
  // Échap, sur « Plus » replié, revient à la liste.
  expect(fireEvent.keyDown(plus, { key: "Escape" })).toBe(false);
  await waitFor(() => expect(location.pathname).toBe("/reception"));
});

it("ouvre Plus du côté libre de la barre au clic comme au clavier", async () => {
  const montrer = vi.fn();
  HTMLElement.prototype.scrollIntoView = montrer;
  try {
    const { vue } = ouvrir();
    const plus = await vue.findByRole("button", { name: "Plus" });
    const milieu = (window.innerHeight - 62) / 2;
    const position = vi.spyOn(plus, "getBoundingClientRect");
    const focus = vi.spyOn(plus, "focus");
    position.mockReturnValue(new DOMRect(0, milieu, 108, 62));
    fireEvent.click(plus);
    const menu = await vue.findByRole("group", { name: "Plus" });
    expect(menu.hasAttribute("data-dessus")).toBe(false);
    expect(menu.style.getPropertyValue("--largeur-bouton")).toBe("108px");
    expect(menu.style.getPropertyValue("--droite")).toBe(
      `${window.innerWidth - 108}px`,
    );
    expect(menu.style.getPropertyValue("--decalage")).toBe(`${milieu + 62}px`);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(montrer).not.toHaveBeenCalled();
    // Replier le menu ne fait rien défiler.
    fireEvent.click(plus);
    await waitFor(() =>
      expect(vue.queryByRole("group", { name: "Plus" })).toBeNull(),
    );
    position.mockReturnValue(new DOMRect(0, milieu + 1, 108, 62));
    expect(fireEvent.keyDown(window, { key: "m" })).toBe(false);
    const rouvert = await vue.findByRole("group", { name: "Plus" });
    expect(rouvert.hasAttribute("data-dessus")).toBe(true);
    expect(montrer.mock.contexts).toEqual([plus]);
    expect(montrer).toHaveBeenCalledWith({ block: "nearest" });
    position.mockReturnValue(new DOMRect(30, 94, 108, 62));
    fireEvent.scroll(vue.getByRole("main"));
    expect(rouvert.hasAttribute("data-dessus")).toBe(false);
    expect(rouvert.style.getPropertyValue("--decalage")).toBe("156px");
    fireEvent.pointerDown(rouvert);
    fireEvent.pointerDown(plus);
    flush();
    expect(plus.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(document.body);
    await waitFor(() =>
      expect(plus.getAttribute("aria-expanded")).toBe("false"),
    );
    position.mockClear();
    fireEvent(window, new Event("resize"));
    expect(position).not.toHaveBeenCalled();
  } finally {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  }
});

it.each([
  [-62, -63],
  [window.innerHeight, window.innerHeight + 1],
])(
  "referme Plus quand la barre quitte le bord de l’écran (%i)",
  async (bord, dehors) => {
    const { vue } = ouvrir();
    const plus = await vue.findByRole("button", { name: "Plus" });
    const position = vi.spyOn(plus, "getBoundingClientRect");
    position.mockReturnValue(new DOMRect(40, bord, 108, 62));
    fireEvent.click(plus);
    await vue.findByRole("group", { name: "Plus" });
    position.mockReturnValue(new DOMRect(40, dehors, 108, 62));
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(plus.getAttribute("aria-expanded")).toBe("false"),
    );
  },
);

it("garde dans le fil la lettre à laquelle on répond, sans gêner la suppression des autres", async () => {
  const { vue, rapide } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  await rapide();
  const commandes = async (auteur: string) => {
    const carte = (await vue.findByRole("button", { name: auteur })).closest(
      "article",
    ) as HTMLElement;
    const menu = carte.querySelector("details") as HTMLDetailsElement;
    menu.open = true;
    fireEvent(menu, new Event("toggle"));
    await within(carte).findByRole("button", { name: "Imprimer" });
    return within(carte).queryByRole("button", {
      name: "Supprimer ce message",
    });
  };
  // La réponse s’écrit sous la lettre de Léa : seule celle de Noa peut partir.
  expect(await commandes("Léa <lea@recette.test>")).toBeNull();
  expect(await commandes("Noa <noa@recette.test>")).toBeTruthy();
});

it("répond sous la lettre active, à partir du brouillon que le serveur prépare", async () => {
  const { vue, serveur, ecritures, rapide, corps } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  // La lettre active est la dernière du fil : la réponse s’ouvre dans sa carte.
  const [premiere, derniere] = vue.getAllByRole("article");
  expect(derniere.contains(reponse)).toBe(true);
  expect(premiere.contains(reponse)).toBe(false);
  expect(vue.getAllByRole("region", { name: "Réponse rapide" })).toHaveLength(
    1,
  );
  await within(reponse).findByText("Réponse à Léa");
  const zone = await corps();
  expect(zone.innerHTML).toBe(CITATION);
  await waitFor(() => expect(document.activeElement).toBe(zone));
  expect(within(reponse).queryByRole("status")).toBeNull();
  const [{ chemin, corps: demande }] = ecritures();
  expect(chemin).toBe("/messages/1-1-4/reply");
  expect(demande?.id).toMatch(/^[0-9a-f-]{36}$/);
  await waitFor(() =>
    expect(window.history.state?.reponsePli).toEqual({
      compte: 3,
      fil: FIL,
      message: lea.id,
      id: demande?.id,
    }),
  );
  // Une réponse à la fois : ses commandes reviennent à sa fermeture.
  for (const nom of ["Répondre", "Répondre à tous", "Transférer"])
    expect(vue.queryByRole("button", { name: nom })).toBe(null);
  // La programmation reste à la rédaction complète.
  within(reponse).getByRole("button", { name: "Envoyer" });
  expect(within(reponse).queryByRole("button", { name: "Programmer…" })).toBe(
    null,
  );

  // Ctrl+S enregistre la réponse écrite, à partir de la version préparée.
  zone.innerHTML = `<p>Entendu.</p>${CITATION}`;
  fireEvent.input(zone);
  expect(within(reponse).queryByRole("status")).toBeNull();
  expect(fireEvent.keyDown(window, { key: "s", ctrlKey: true })).toBe(false);
  await waitFor(() =>
    expect([...serveur.brouillons.values()][0]?.version).toBe(2),
  );
  expect(ecritures()[1]).toMatchObject({
    methode: "PUT",
    chemin: `/drafts/${demande?.id}`,
    corps: { version_attendue: 1, html: `<p>Entendu.</p>${CITATION}` },
  });
  // Fermer garde la réponse enregistrée et rend les commandes.
  fireEvent.click(within(reponse).getByRole("button", { name: "Fermer" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBe(null);
  expect(ecritures()).toHaveLength(2);
  expect(serveur.brouillons.size).toBe(1);
  fireEvent.click(vue.getByRole("button", { name: "Répondre Brouillon" }));
  expect((await corps()).innerHTML).toBe(`<p>Entendu.</p>${CITATION}`);
  expect(ecritures()).toHaveLength(2);
});

it("ne laisse pas de brouillon pour une réponse fermée sans avoir été écrite", async () => {
  const { vue, serveur, ecritures, rapide, corps } = ouvrir(
    `${ROUTE}/message/1-1-3`,
  );
  fireEvent.click(await vue.findByRole("button", { name: "Plus" }));
  fireEvent.click(await vue.findByRole("button", { name: "Répondre à tous" }));
  const reponse = await rapide();
  // La lettre choisie par son lien est la première : la réponse la suit.
  expect(vue.getAllByRole("article")[0].contains(reponse)).toBe(true);
  await within(reponse).findByText("Réponse à Léa, bob@exemple.test");
  expect(ecritures()[0].chemin).toBe("/messages/1-1-3/reply-all");
  fireEvent.click(within(reponse).getByRole("button", { name: "Fermer" }));
  await vue.findByRole("button", { name: "Répondre" });
  await waitFor(() => expect(serveur.brouillons.size).toBe(0));
  // Sans brouillon, Répondre à tous retourne dans le menu Plus.
  expect(vue.queryByRole("button", { name: /^Répondre à tous/ })).toBeNull();
  expect(ecritures().map((demande) => demande.methode)).toEqual([
    "POST",
    "DELETE",
  ]);

  // Écrite puis abandonnée, la réponse jamais enregistrée ne laisse rien non plus.
  fireEvent.click(vue.getByRole("button", { name: "Répondre" }));
  const seconde = await rapide();
  const zone = await corps();
  zone.innerHTML = "<p>Brouillon</p>";
  fireEvent.input(zone);
  fireEvent.click(within(seconde).getByRole("button", { name: "Fermer" }));
  const question = await vue.findByRole("dialog", {
    name: "Conserver vos modifications ?",
  });
  fireEvent.click(
    within(question).getByRole("button", {
      name: "Abandonner les modifications",
    }),
  );
  await vue.findByRole("button", { name: "Répondre" });
  await waitFor(() => expect(serveur.brouillons.size).toBe(0));
  expect(ecritures().map((demande) => demande.methode)).toEqual([
    "POST",
    "DELETE",
    "POST",
    "DELETE",
  ]);
});

it("conserve à la fermeture la réponse écrite", async () => {
  const { vue, serveur, ecritures, rapide, corps } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  const zone = await corps();
  zone.innerHTML = "<p>Entendu.</p>";
  fireEvent.input(zone);
  fireEvent.click(within(reponse).getByRole("button", { name: "Fermer" }));
  const question = await vue.findByRole("dialog", {
    name: "Conserver vos modifications ?",
  });
  fireEvent.click(within(question).getByRole("button", { name: "Conserver" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(ecritures().map((demande) => demande.methode)).toEqual([
    "POST",
    "PUT",
  ]);
  expect([...serveur.brouillons.values()][0].html).toBe("<p>Entendu.</p>");
});

it("annonce une réponse que la messagerie n’a pas pu préparer, puis réessaie", async () => {
  const { vue, serveur, ecritures, rapide, corps } = ouvrir();
  const retenue = reponseRetenue<void>();
  serveur.retenue = retenue.promise;
  serveur.pannes.POST = 503;
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  // Tant que la messagerie n’a pas répondu, la préparation est annoncée, pas un échec.
  await within(reponse).findByText("Préparation de la réponse…");
  expect(window.history.state?.reponsePli).toBeUndefined();
  expect(within(reponse).queryByRole("alert")).toBe(null);
  retenue.resolve();
  await within(reponse).findByText("La réponse n’a pas pu être préparée.");
  expect(within(reponse).queryByText("Préparation de la réponse…")).toBe(null);
  expect(vue.queryByRole("textbox", { name: "Contenu du message" })).toBe(null);
  // Sans brouillon préparé, il n’y a rien à enregistrer : seule la fermeture reste.
  expect(within(reponse).queryByRole("button", { name: "Enregistrer" })).toBe(
    null,
  );
  within(reponse).getByRole("button", { name: "Fermer" });
  fireEvent.click(within(reponse).getByRole("button", { name: "Réessayer" }));
  expect((await corps()).innerHTML).toBe(CITATION);
  // La nouvelle tentative porte le même identifiant de brouillon.
  const [premiere, seconde] = ecritures();
  expect(seconde.corps?.id).toBe(premiere.corps?.id);
  expect(within(reponse).queryByRole("alert")).toBe(null);
});

it("passe à la rédaction complète puis revient à la lettre d’origine", async () => {
  const { vue, serveur, ecritures, rapide, corps } = ouvrir(
    `${ROUTE}/message/1-1-3`,
  );
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  const zone = await corps();
  zone.innerHTML = "<p>Entendu.</p>";
  fireEvent.input(zone);
  fireEvent.click(within(reponse).getByRole("button", { name: "Agrandir" }));
  await vue.findByRole("heading", { name: "Écrire" });
  const id = ecritures()[0].corps?.id;
  expect(window.location.pathname).toBe(`/ecrire/${id}`);
  // Le même brouillon s’y poursuit, sans relecture : destinataires, objet et saisie.
  await vue.findByRole("button", { name: "Corriger lea@recette.test" });
  expect(
    (vue.getByRole("textbox", { name: "Objet" }) as HTMLInputElement).value,
  ).toBe("Re: Le jardin");
  expect((await corps()).innerHTML).toBe("<p>Entendu.</p>");
  expect(serveur.demandes.filter((d) => d.methode === "GET")).toEqual([]);
  // Fermer en conservant rouvre le fil sur la lettre à laquelle on répondait.
  fireEvent.click(vue.getByRole("button", { name: "Fermer" }));
  fireEvent.click(await vue.findByRole("button", { name: "Conserver" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-3`);
  expect(ecritures().map((demande) => demande.methode)).toEqual([
    "POST",
    "PUT",
  ]);
});

it("agrandit la réponse avec son texte, son identité, ses destinataires et le passage choisi", async () => {
  const { vue, ecritures, rapide, corps } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  // La ligne De nomme l’identité de la réponse.
  await within(reponse).findByText(
    (_, element) =>
      element?.tagName === "P" &&
      element.textContent === "De alice@recette.test",
  );
  const zone = await corps();
  zone.innerHTML = `<p>Entendu, à samedi.</p>${CITATION}`;
  fireEvent.input(zone);
  const saisie = zone.querySelector("p")?.firstChild as Text;
  (window.getSelection() as Selection).setBaseAndExtent(saisie, 11, saisie, 17);
  await waitFor(() => expect(window.history.state?.reponsePli).toBeTruthy());
  const { reponsePli: _position, ...entree } = window.history.state;
  const focus: EventTarget[] = [];
  document.addEventListener("focusin", (e) => focus.push(e.target as Node));
  const agrandir = within(reponse).getByRole("button", { name: "Agrandir" });
  // Le clic laisse la sélection dans le corps jusqu’au relevé.
  expect(fireEvent.mouseDown(agrandir)).toBe(false);
  fireEvent.click(agrandir);
  await vue.findByRole("heading", { name: "Écrire" });
  const id = ecritures()[0].corps?.id;
  expect(window.location.pathname).toBe(`/ecrire/${id}`);
  await vue.findByRole("button", { name: "Corriger lea@recette.test" });
  const formulaire = vue
    .getByRole("textbox", { name: "Objet" })
    .closest("form") as HTMLElement;
  expect(
    within(formulaire).getByText("alice@recette.test").parentElement
      ?.textContent,
  ).toBe("De alice@recette.test");
  // Le corps reprend la saisie et le passage choisi, à la place du champ À.
  const plein = await corps();
  await waitFor(() => expect(document.activeElement).toBe(plein));
  expect(plein.innerHTML).toBe(`<p>Entendu, à samedi.</p>${CITATION}`);
  expect((window.getSelection() as Selection).toString()).toBe("samedi");
  expect(focus).not.toContain(vue.getByRole("combobox", { name: "À" }));
  // Abandonnée, la réponse jamais enregistrée disparaît. Le fil retrouve son entrée
  // d’historique, sur la lettre à laquelle on répondait.
  fireEvent.click(vue.getByRole("button", { name: "Fermer" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Abandonner les modifications" }),
  );
  await vue.findByRole("button", { name: "Répondre" });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-4`);
  expect(window.history.state).toEqual(entree);
  await waitFor(() =>
    expect(ecritures().map((demande) => demande.methode)).toEqual([
      "POST",
      "DELETE",
    ]),
  );
});

it("réduit la réponse agrandie, la rouvre depuis le fil et la reprend après un détour", async () => {
  const { vue, serveur, ecritures, rapide, corps } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  const zone = await corps();
  zone.innerHTML = `<p>Entendu.</p>${CITATION}`;
  fireEvent.input(zone);
  fireEvent.click(within(reponse).getByRole("button", { name: "Agrandir" }));
  await vue.findByRole("heading", { name: "Écrire" });
  const ecrire = window.location.pathname;
  // Réduite, elle rend son fil sur la lettre visée, que l’adresse ne nommait pas.
  fireEvent.click(vue.getByRole("button", { name: "Réduire" }));
  const reprendre = await vue.findByRole("button", {
    name: "Répondre Brouillon",
  });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-4`);
  // Jamais enregistrée, elle porte pourtant le badge : la commande la rouvre en grand.
  fireEvent.click(reprendre);
  await vue.findByRole("heading", { name: "Écrire" });
  expect(window.location.pathname).toBe(ecrire);
  expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Réduire" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Retour · Réception" }),
  );
  await waitFor(() => expect(window.location.pathname).toBe("/reception"));
  fireEvent.click(
    vue.getByRole("button", {
      name: "Reprendre la rédaction · Re: Le jardin",
    }),
  );
  expect((await corps()).innerHTML).toBe(`<p>Entendu.</p>${CITATION}`);
  // Conservée après ce détour, elle rouvre quand même sa lettre d’origine.
  fireEvent.click(vue.getByRole("button", { name: "Fermer" }));
  fireEvent.click(await vue.findByRole("button", { name: "Conserver" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-4`);
  expect(ecritures().map((demande) => demande.methode)).toEqual([
    "POST",
    "PUT",
  ]);
  expect(serveur.brouillons.size).toBe(1);
  // La lettre a pris la place de la page fermée : le retour du navigateur ne la rouvre pas.
  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe("/reception"));
});

it("rouvre sous sa lettre une réponse quittée en grand sans être réduite", async () => {
  const { vue, ecritures, rapide, corps } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const zone = await corps();
  zone.innerHTML = `<p>Entendu.</p>${CITATION}`;
  fireEvent.input(zone);
  fireEvent.click(
    within(await rapide()).getByRole("button", { name: "Agrandir" }),
  );
  await vue.findByRole("heading", { name: "Écrire" });
  // Le retour du navigateur referme la page sans la réduire.
  window.history.back();
  fireEvent.click(
    await vue.findByRole("button", { name: "Répondre Brouillon" }),
  );
  const reponse = await rapide();
  expect(vue.getAllByRole("article")[1].contains(reponse)).toBe(true);
  expect((await corps()).innerHTML).toBe(`<p>Entendu.</p>${CITATION}`);
  expect(ecritures().map((demande) => demande.methode)).toEqual(["POST"]);
});

it("ne rouvre pas sous sa lettre une réponse que la rédaction réduite tient encore", async () => {
  const draft = {
    ...prepare("0190a1b2-0000-7000-8000-0000000000c7", lea.id, "reply"),
    version: 2,
    html: "<p>En grand.</p>",
  };
  const { vue, ecritures } = ouvrir(`/ecrire/${draft.id}`, [draft]);
  await vue.findByRole("button", { name: "Corriger lea@recette.test" });
  // Réduite après une arrivée directe, la réponse rejoint sa lettre d’origine.
  fireEvent.click(vue.getByRole("button", { name: "Réduire" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-4`);
  // L’historique la désignerait sous sa lettre, comme après un autre parcours.
  window.history.replaceState(
    {
      ...window.history.state,
      reponsePli: { compte: 3, fil: FIL, message: lea.id, id: draft.id },
    },
    "",
  );
  fireEvent.click(
    vue.getByRole("button", {
      name: "Reprendre la rédaction · Re: Le jardin",
    }),
  );
  await vue.findByRole("heading", { name: "Écrire" });
  fireEvent.click(vue.getByRole("button", { name: "Réduire" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBeNull();
  expect(ecritures()).toEqual([]);
});

it("transfère dans la rédaction complète avec les pièces reprises", async () => {
  const { vue, ecritures } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Plus" }));
  fireEvent.click(await vue.findByRole("button", { name: "Transférer" }));
  await vue.findByRole("heading", { name: "Écrire" });
  expect(ecritures()[0].chemin).toBe("/messages/1-1-4/forward");
  expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBe(null);
  const pieces = await vue.findByRole("list", {
    name: "Pièces reprises du message transféré",
  });
  expect(pieces.textContent).toBe("plan.pdf application/pdf · 1 234 o");
  expect(
    (vue.getByRole("textbox", { name: "Objet" }) as HTMLInputElement).value,
  ).toBe("Fwd: Le jardin");
  // Fermé sans avoir été écrit, le transfert ne laisse pas de brouillon. Le fil
  // se rouvre sur la lettre transférée, que son adresse ne nommait pas.
  fireEvent.click(vue.getByRole("button", { name: "Fermer" }));
  await vue.findByRole("button", { name: "Répondre" });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-4`);
  await waitFor(() =>
    expect(ecritures().map((demande) => demande.methode)).toEqual([
      "POST",
      "DELETE",
    ]),
  );
});

it("rejoint le fil d’origine en fermant une réponse ouverte par son adresse", async () => {
  const connu = {
    ...prepare("0190a1b2-0000-7000-8000-0000000000c3", "1-1-3", "reply"),
    version: 2,
  };
  const { vue, ecritures } = ouvrir(`/ecrire/${connu.id}`, [connu]);
  await vue.findByRole("button", { name: "Corriger lea@recette.test" });
  expect(vue.queryByRole("list", { name: /Pièces reprises/ })).toBe(null);
  fireEvent.click(vue.getByRole("button", { name: "Fermer" }));
  await vue.findByRole("button", { name: "Répondre Brouillon" });
  expect(window.location.pathname).toBe(`${ROUTE}/message/1-1-3`);
  // Le brouillon repris, déjà enregistré, reste en place.
  expect(ecritures()).toEqual([]);
});

it("garde le brouillon dans la barre et évite une deuxième réponse depuis Plus", async () => {
  const draft = {
    ...prepare("0190a1b2-0000-7000-8000-0000000000c5", noa.id, "reply-all"),
    version: 2,
    html: "<p>Je vous confirme ma présence.</p>",
  };
  const { vue, rapide } = ouvrir(ROUTE, [draft]);
  const reprendre = await vue.findByRole("button", {
    name: "Répondre à tous Brouillon",
  });
  const plus = vue.getByRole("button", { name: "Plus" });
  fireEvent.click(plus);
  const menu = () => within(vue.getByRole("group", { name: "Plus" }));
  expect(menu().queryByRole("button", { name: /^Répondre à tous/ })).toBeNull();
  menu().getByRole("button", { name: "Transférer" });
  fireEvent.click(plus);
  fireEvent.click(reprendre);
  await rapide();
  fireEvent.click(plus);
  expect(menu().queryByRole("button", { name: /^Transférer/ })).toBeNull();
  expect(fireEvent.keyDown(plus, { key: "f" })).toBe(true);
  menu().getByRole("button", { name: "Déplacer" });
});

it("reprend une réponse à tous sur sa lettre, puis retire le badge après suppression", async () => {
  const draft = {
    ...prepare("0190a1b2-0000-7000-8000-0000000000c4", noa.id, "reply-all"),
    version: 2,
    html: "<p>À samedi.</p>",
  };
  const { vue, rapide, corps, ecritures } = ouvrir(ROUTE, [draft]);
  const reprendre = await vue.findByRole("button", {
    name: "Répondre à tous Brouillon",
  });
  vue.getByRole("button", { name: "Répondre" });
  fireEvent.click(reprendre);
  expect(vue.getAllByRole("article")[0].contains(await rapide())).toBe(true);
  expect((await corps()).innerHTML).toBe(draft.html);
  fireEvent.click(vue.getByRole("button", { name: "Agrandir" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer le brouillon" }),
  );
  fireEvent.click(await vue.findByRole("button", { name: "Supprimer" }));
  // Sans brouillon, Répondre à tous quitte la barre pour le menu Plus.
  await waitFor(() =>
    expect(
      vue.queryByRole("button", { name: "Répondre à tous Brouillon" }),
    ).toBeNull(),
  );
  await waitFor(() => expect(vue.queryByText("Brouillon")).toBeNull());
  expect(ecritures().map((d) => d.methode)).toEqual(["DELETE"]);
});

it.each([
  { route: ROUTE, attendue: lea },
  { route: `${ROUTE}/message/${noa.id}`, attendue: noa },
])(
  "reprend la bonne lettre quand deux réponses existent sur $route",
  async ({ route, attendue }) => {
    const drafts = [noa, lea].map((m, i) => ({
      ...prepare(`0190a1b2-0000-7000-8000-0000000000d${i}`, m.id, "reply"),
      version: 2,
      html: `<p>Pour ${m.nom}</p>`,
    }));
    const { vue, corps, ecritures } = ouvrir(route, drafts);
    fireEvent.click(
      await vue.findByRole("button", { name: "Répondre Brouillon" }),
    );
    expect((await corps()).textContent).toBe(`Pour ${attendue.nom}`);
    expect(ecritures()).toEqual([]);
  },
);

it("garde la réponse lisible quand la messagerie n’a pas de dossier Brouillons", async () => {
  const draft: Brouillon = {
    ...prepare("0190a1b2-0000-7000-8000-0000000000c5", lea.id, "reply"),
    version: 2,
    depot: "sans_dossier",
    html: "<p>À demain.</p>",
  };
  const { vue, rapide, corps } = ouvrir(ROUTE, [draft]);
  fireEvent.click(
    await vue.findByRole("button", { name: "Répondre Brouillon" }),
  );
  expect((await corps()).innerHTML).toBe(draft.html);
  const commandes = within(await rapide()).getByRole("button", {
    name: "Enregistrer",
  }).parentElement;
  expect(commandes?.querySelector("p")).toBeNull();
});

it.each([
  { fil: FIL, compte: 3, ouverte: true },
  { fil: "1/autre", compte: 3, ouverte: false },
  { fil: FIL, compte: 4, ouverte: false },
])(
  "restaure la réponse de l’historique pour le fil $fil et le compte $compte",
  async ({ fil, compte, ouverte }) => {
    const draft = {
      ...prepare("0190a1b2-0000-7000-8000-0000000000c6", lea.id, "reply"),
      version: 2,
      html: "<p>Reprise ici.</p>",
    };
    const { vue, corps, ecritures } = ouvrir(ROUTE, [draft], {
      reponsePli: { fil, compte, message: lea.id, id: draft.id },
    });
    if (ouverte) {
      expect((await corps()).innerHTML).toBe(draft.html);
      fireEvent.click(vue.getByRole("button", { name: "Fermer" }));
      expect(window.history.state?.reponsePli).toBeUndefined();
    }
    await vue.findByRole("button", { name: "Répondre Brouillon" });
    expect(vue.queryByRole("region", { name: "Réponse rapide" })).toBeNull();
    expect(ecritures()).toEqual([]);
  },
);

it("répond en texte et envoie par Ctrl ou Cmd + Entrée quand la boîte le permet", async () => {
  preferences = { format: "texte", raccourci_envoi: true };
  // Lues après l’ouverture de la réponse, les préférences ne font lever aucune erreur.
  const erreurs = vi.spyOn(console, "error");
  onTestFinished(() => erreurs.mockRestore());
  const { vue, ecritures, rapide } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  const zone = (await within(reponse).findByRole("textbox", {
    name: "Contenu du message",
  })) as HTMLTextAreaElement;
  expect([zone.tagName, zone.value]).toEqual([
    "TEXTAREA",
    "\n\nLéa a écrit :\n> Texte",
  ]);
  // Le curseur attend au début, devant la citation.
  await waitFor(() => expect(document.activeElement).toBe(zone));
  expect([zone.selectionStart, zone.selectionEnd]).toEqual([0, 0]);
  fireEvent.input(zone, {
    target: { value: "Entendu.\n\nLéa a écrit :\n> Texte" },
  });
  await waitFor(() =>
    expect(fireEvent.keyDown(window, { key: "Enter", ctrlKey: true })).toBe(
      false,
    ),
  );
  await waitFor(() =>
    expect(ecritures().map((d) => d.methode)).toEqual(["POST", "PUT", "POST"]),
  );
  expect(ecritures()[1].corps).toMatchObject({
    texte: "Entendu.\n\nLéa a écrit :\n> Texte",
    html: "",
    format: "texte",
  });
  expect(ecritures()[2].chemin).toMatch(/^\/drafts\/[0-9a-f-]{36}\/send$/);
  expect(erreurs).not.toHaveBeenCalled();
});

it("agrandit une réponse en texte sur le passage choisi", async () => {
  preferences = { format: "texte", raccourci_envoi: false };
  const { vue, rapide } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  const reponse = await rapide();
  const zone = (await within(reponse).findByRole("textbox", {
    name: "Contenu du message",
  })) as HTMLTextAreaElement;
  const texte = "Entendu, à samedi.\n\nLéa a écrit :\n> Texte";
  fireEvent.input(zone, { target: { value: texte } });
  zone.setSelectionRange(11, 17);
  await waitFor(() => expect(window.history.state?.reponsePli).toBeTruthy());
  const focus: EventTarget[] = [];
  document.addEventListener("focusin", (e) => focus.push(e.target as Node));
  fireEvent.click(within(reponse).getByRole("button", { name: "Agrandir" }));
  await vue.findByRole("heading", { name: "Écrire" });
  // La zone de texte reprend la saisie et le passage choisi, à la place du champ À.
  const plein = (await vue.findByRole("textbox", {
    name: "Contenu du message",
  })) as HTMLTextAreaElement;
  await waitFor(() => expect(document.activeElement).toBe(plein));
  expect([plein.value, plein.selectionStart, plein.selectionEnd]).toEqual([
    texte,
    11,
    17,
  ]);
  expect(focus).not.toContain(vue.getByRole("combobox", { name: "À" }));
});

it("n’envoie pas une réponse rapide par Ctrl + Entrée sans le réglage", async () => {
  const { vue, ecritures, rapide, corps } = ouvrir();
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  await rapide();
  const zone = await corps();
  expect(zone.tagName).toBe("DIV");
  await new Promise((suite) => setTimeout(suite));
  expect(fireEvent.keyDown(window, { key: "Enter", ctrlKey: true })).toBe(true);
  await new Promise((suite) => setTimeout(suite));
  expect(ecritures().map((d) => d.methode)).toEqual(["POST"]);
});

it.each([
  ["Répondre", "reply"],
  ["Transférer", "forward"],
])(
  "depuis les trois points, « %s » vise la lettre choisie même repliée",
  async (name, action) => {
    const { vue, ecritures } = ouvrir();
    const carte = (await vue.findAllByRole("article"))[0];
    const menu = carte.querySelector("details") as HTMLDetailsElement;
    menu.open = true;
    fireEvent(menu, new Event("toggle"));
    fireEvent.click(await within(carte).findByRole("button", { name }));
    expect(menu.open).toBe(false);
    await waitFor(() =>
      expect(ecritures()[0]?.chemin).toBe(`/messages/1-1-3/${action}`),
    );
  },
);
