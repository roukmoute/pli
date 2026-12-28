import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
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
import { fil as ligne, page } from "../../tests/fils";
import reception from "../../tests/reception-vide.json";
import { croiser, oublierVeilles, Veille } from "../../tests/veille";
import App from "../App";
import type { Brouillon } from "../sync/brouillons-api";
import type { PreferencesRedaction } from "../sync/identites";
import type { Entete } from "../sync/lecture";
import * as lecture from "../sync/lecture";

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
let preferences: PreferencesRedaction;
beforeEach(() => {
  preferences = { format: "texte", raccourci_envoi: false };
});
afterEach(() => {
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
  oublierVeilles();
  vi.unstubAllGlobals();
});

const ROUTE = "/repondre-plus-tard/a-la-suite";
// Midi le 1er janvier 2025 à l’heure locale : la date affichée ne dépend pas du fuseau.
const MIDI = new Date(2025, 0, 1, 12).getTime() / 1000;
// Trois fils en attente, du plus récent au plus ancien, chacun avec sa lettre.
const FILS = [
  {
    id: "1/plan",
    date: MIDI + 300,
    lettre: "1-1-3",
    nom: "Léa",
    adresse: "lea",
  },
  {
    id: "1/devis",
    date: MIDI + 200,
    lettre: "1-1-4",
    nom: "Noa",
    adresse: "noa",
  },
  {
    id: "1/sortie",
    date: MIDI + 100,
    lettre: "1-1-5",
    nom: null,
    adresse: "bob",
  },
].map((f) => ({
  ...f,
  objet: `Objet ${f.id.slice(2)}`,
  adresse: `${f.adresse}@recette.test`,
}));
type FilDeTest = (typeof FILS)[number];

function entete(f: FilDeTest, brouillons: Entete["brouillons"]): Entete {
  return {
    id: f.lettre,
    nom: f.nom,
    adresse: f.adresse,
    objet: f.objet,
    date: f.date,
    destinataires: {},
    non_lu: false,
    pile: "repondre_plus_tard",
    ...(brouillons && { brouillons }),
  };
}

// Réponse que le serveur prépare, adressée à l’expéditeur de la lettre.
function prepare(id: string, f: FilDeTest): Brouillon {
  return {
    id,
    version: 1,
    identite: "alice@recette.test",
    nom_identite: "",
    format: preferences.format,
    destinataires: {
      to: [{ address: f.adresse, name: f.nom }],
      cc: [],
      bcc: [],
    },
    objet: `Re: ${f.objet}`,
    texte: `\n\n${f.nom ?? f.adresse} a écrit :\n> Texte`,
    html: "",
    modifie: 1764374400,
    depot: "depose",
    en_reponse_a: `${f.lettre}@recette.test`,
    references: [`${f.lettre}@recette.test`],
    origine: { message: f.lettre, fil: f.id, genre: "reply" },
    pieces_reprises: [],
    pieces: [],
  };
}

interface Demande {
  methode: string;
  chemin: string;
  corps?: Record<string, unknown>;
}

function ouvrir(route = ROUTE) {
  window.history.replaceState(null, "", route);
  const serveur = {
    pile: FILS.map((f) => f.id),
    brouillons: new Map<string, Brouillon>(),
    demandes: [] as Demande[],
    /** Réponses aux prochaines demandes d’envoi, sinon une mise en file. */
    envois: [] as Response[],
    /** Réponses aux prochaines lectures de la pile, sinon la pile entière. */
    lecturesPile: [] as Response[],
    /** Fils dont la lecture échoue. */
    filsEnPanne: new Set<string>(),
    fils: new Map(FILS.map((f) => [f.id, [f]])),
    /** Les réponses se préparent sans objet. */
    sansObjet: false,
    adresses: new Map<string, string>(),
    echecsPreparation: new Set<string>(),
    echecsCorps: new Set<string>(),
    avecPiece: new Set<string>(),
    pannePiece: false,
    /** Les écritures de brouillon échouent. */
    ecrituresEnPanne: false,
    /** Retient la réponse à une demande jusqu’à la promesse rendue. */
    retenir: (() => undefined) as (
      demande: Demande,
    ) => Promise<void> | undefined,
  };
  const filDe = (lettre: string) => FILS.find((f) => f.lettre === lettre);
  // Comme le serveur, une lettre sans brouillon ne porte pas ce champ.
  const brouillonsDe = (f: FilDeTest) => {
    const genres = Object.fromEntries(
      [...serveur.brouillons.values()].flatMap((b) =>
        b.origine?.message === f.lettre && b.version > 1
          ? [[b.origine.genre, b.id]]
          : [],
      ),
    );
    return Object.keys(genres).length ? genres : undefined;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const chemin = url.replace("/api/v1", "");
      const methode = init?.method || "GET";
      const corps =
        init?.body && typeof init.body === "string"
          ? JSON.parse(init.body)
          : undefined;
      const demande = { methode, chemin, ...(corps && { corps }) };
      serveur.demandes.push(demande);
      await serveur.retenir(demande);
      if (chemin.endsWith("/attachments"))
        return serveur.pannePiece
          ? new Response(null, { status: 413 })
          : Response.json({
              recu: new Headers(init?.headers).get("X-Pli-Taille"),
            });
      if (chemin === "/session")
        return Response.json({
          account_id: 3,
          address: "alice@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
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
      if (chemin.startsWith("/views/repondre_plus_tard")) {
        const reponse = serveur.lecturesPile.shift();
        if (reponse) return reponse;
        const lignes = FILS.filter((f) => serveur.pile.includes(f.id)).map(
          (f) => ({
            ...ligne(f.id, f.date, false),
            objet: f.objet,
            message: f.lettre,
            expediteur: { nom: f.nom, adresse: f.adresse },
          }),
        );
        return Response.json({
          ...page(lignes),
          compte: 3,
          vue: "repondre_plus_tard",
          total: lignes.length,
        });
      }
      const fil = chemin.match(/^\/threads\/(.+)$/);
      if (fil) {
        const id = decodeURIComponent(fil[1]);
        if (serveur.filsEnPanne.has(id))
          return new Response(null, { status: 503 });
        return Response.json(
          (serveur.fils.get(id) ?? []).map((f) => entete(f, brouillonsDe(f))),
        );
      }
      if (serveur.echecsCorps.has(chemin))
        return new Response(null, { status: 503 });
      if (/^\/messages\/[^/]+$/.test(chemin))
        return Response.json({
          etat: "disponible",
          version: 1,
          contenu: {
            html: "<p>Texte</p>",
            images: [],
            pieces: serveur.avecPiece.has(chemin) ? [{ nom: "plan.pdf" }] : [],
          },
        });
      const preparation = chemin.match(/^\/messages\/([^/]+)\/reply$/);
      if (preparation) {
        const origine = filDe(preparation[1]);
        if (!origine) throw new Error(`Lettre inconnue ${preparation[1]}`);
        if (serveur.echecsPreparation.has(origine.id))
          return new Response(null, { status: 503 });
        const neuf = prepare(corps.id, origine);
        const cible = serveur.adresses.get(origine.id);
        if (cible !== undefined)
          neuf.destinataires.to = cible ? [{ name: null, address: cible }] : [];
        if (serveur.sansObjet) neuf.objet = "";
        serveur.brouillons.set(neuf.id, neuf);
        return Response.json(neuf);
      }
      if (methode === "POST" && chemin.endsWith("/send"))
        return (
          serveur.envois.shift() ??
          Response.json(
            { id: corps.operation, etat: "en_attente" },
            { status: 202 },
          )
        );
      if (chemin.startsWith("/sends/"))
        return Response.json({ id: chemin.slice(7), etat: "en_attente" });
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
        if (serveur.ecrituresEnPanne)
          return Response.json(
            { code: "panne", message: "Panne." },
            { status: 503 },
          );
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
  const envois = () => ecritures().filter((d) => d.chemin.endsWith("/send"));
  const position = () =>
    waitFor(() => {
      const statut = vue.getByRole("status", { name: "Répondre à la suite" });
      if (!statut.textContent) throw new Error("Position absente");
      return statut.textContent;
    });
  const fil = () => vue.findByRole("article");
  const sujet = async () => (await fil()).querySelector("h2")?.textContent;
  const surLeFil = (objet: string) =>
    waitFor(async () => expect(await sujet()).toBe(objet));
  const zone = async () =>
    (await within(await fil()).findByRole("textbox", {
      name: "Contenu du message",
    })) as HTMLTextAreaElement;
  const bouton = async (nom: string) =>
    within(await fil()).findByRole("button", { name: nom });
  return {
    vue,
    serveur,
    ecritures,
    envois,
    position,
    sujet,
    surLeFil,
    zone,
    bouton,
  };
}

it("répond au premier fil, ignore le deuxième, garde le troisième et le retrouve sur son fil", async () => {
  const { vue, serveur, ecritures, envois, position, surLeFil, zone, bouton } =
    ouvrir();
  await vue.findByRole("heading", { level: 1, name: "Répondre à la suite" });
  await surLeFil("Objet plan");
  expect(await position()).toBe("1 sur 3");
  const lettre = await vue.findByRole("article");
  await within(lettre).findByText("Léa");
  const heure = lettre.querySelector("header time");
  expect(heure?.getAttribute("datetime")).toBe(
    new Date((MIDI + 300) * 1000).toISOString(),
  );
  expect(heure?.textContent).toBe("1 janv. 2025, 12:05");
  const reponse = await within(lettre).findByRole("region", {
    name: "Votre réponse",
  });
  await within(reponse).findByText("Réponse à Léa");
  const premiere = await zone();
  await waitFor(() => expect(document.activeElement).toBe(premiere));
  fireEvent.input(premiere, { target: { value: "Entendu pour le plan." } });
  fireEvent.click(await bouton("Envoyer et passer au suivant"));
  await surLeFil("Objet devis");
  expect(await position()).toBe("2 sur 3");
  const [plan] = [...serveur.brouillons.values()];
  expect(envois()).toEqual([
    {
      methode: "POST",
      chemin: `/drafts/${plan.id}/send`,
      corps: {
        operation: expect.any(String),
        version_attendue: 2,
        confirmer_sans_objet: false,
        sortir_de_la_pile: true,
      },
    },
  ]);
  expect(plan).toMatchObject({
    texte: "Entendu pour le plan.",
    origine: { message: "1-1-3", fil: "1/plan" },
  });
  // Le deuxième fil reçoit sa propre réponse, que l’on ignore intacte.
  await within(await vue.findByRole("article")).findByText("Réponse à Noa");
  await zone();
  fireEvent.click(await bouton("Ignorer"));
  await surLeFil("Objet sortie");
  expect(await position()).toBe("3 sur 3");
  // Le troisième fil s’interrompt en brouillon : quitter le garde et rend la pile.
  await within(await vue.findByRole("article")).findByText(
    "Réponse à bob@recette.test",
  );
  // Sans nom, l’expéditeur se présente par son adresse.
  expect(
    (await vue.findByRole("article")).querySelector("header strong")
      ?.textContent,
  ).toBe("bob@recette.test");
  fireEvent.input(await zone(), { target: { value: "Je regarde samedi." } });
  fireEvent.click(await bouton("Quitter"));
  await waitFor(() =>
    expect(window.location.pathname).toBe("/repondre-plus-tard"),
  );
  expect(
    [...serveur.brouillons.values()].map((b) => [b.origine?.fil, b.texte]),
  ).toEqual([
    ["1/plan", "Entendu pour le plan."],
    ["1/sortie", "Je regarde samedi."],
  ]);
  const sortie = [...serveur.brouillons.values()][1];
  expect(sortie.version).toBe(2);
  expect(envois()).toHaveLength(1);
  // La réponse acceptée a sorti le premier fil. Le mode repris retrouve le brouillon.
  serveur.pile = ["1/devis", "1/sortie"];
  fireEvent.click(
    await vue.findByRole("link", { name: "Répondre à la suite" }),
  );
  await surLeFil("Objet devis");
  expect(await position()).toBe("1 sur 2");
  await zone();
  fireEvent.click(await bouton("Ignorer"));
  await surLeFil("Objet sortie");
  expect(await position()).toBe("2 sur 2");
  expect((await zone()).value).toBe("Je regarde samedi.");
  await within(await vue.findByRole("article")).findByText(
    "Réponse à bob@recette.test",
  );
  expect(
    ecritures()
      .filter((d) => d.chemin.endsWith("/reply"))
      .map((d) => d.chemin),
  ).toEqual([
    "/messages/1-1-3/reply",
    "/messages/1-1-4/reply",
    "/messages/1-1-5/reply",
    "/messages/1-1-4/reply",
  ]);
  fireEvent.click(await bouton("Ignorer"));
  await waitFor(async () =>
    expect(await position()).toBe("Vous avez parcouru toute la pile."),
  );
  expect(
    vue.getByRole("link", { name: "Revenir à la pile" }).getAttribute("href"),
  ).toBe("/repondre-plus-tard");
  // Le brouillon gardé n’a été ni retouché ni retiré en passant.
  expect(serveur.brouillons.get(sortie.id)?.version).toBe(2);
  expect(ecritures().filter((d) => d.methode === "DELETE")).toHaveLength(2);
});

it("garde le fil à l’écran tant que sa réponse n’est pas en file", async () => {
  const { vue, serveur, envois, position, surLeFil, zone, bouton } = ouvrir();
  serveur.sansObjet = true;
  fireEvent.input(await zone(), { target: { value: "Entendu." } });
  // Un objet vide demande confirmation ; continuer à écrire n’envoie rien.
  fireEvent.click(await bouton("Envoyer et passer au suivant"));
  fireEvent.click(
    await vue.findByRole("button", { name: "Continuer à écrire" }),
  );
  await waitFor(() =>
    expect(
      vue.queryByRole("dialog", { name: "Envoyer ce message sans objet ?" }),
    ).toBeNull(),
  );
  expect(envois()).toHaveLength(0);
  // Un refus du serveur garde le fil et sa réponse.
  serveur.envois.push(
    Response.json(
      {
        code: "destinataires_invalides",
        message:
          "Indiquez au moins un destinataire et vérifiez chaque adresse.",
      },
      { status: 422 },
    ),
    new Response(null, { status: 503 }),
  );
  fireEvent.click(await bouton("Envoyer et passer au suivant"));
  fireEvent.click(
    await vue.findByRole("button", { name: "Envoyer sans objet" }),
  );
  expect(
    (await within(await vue.findByRole("article")).findByRole("alert"))
      .textContent,
  ).toBe("Indiquez au moins un destinataire et vérifiez chaque adresse.");
  expect(envois().map((d) => d.corps)).toEqual([
    expect.objectContaining({
      confirmer_sans_objet: true,
      sortir_de_la_pile: true,
    }),
  ]);
  // Une confirmation indisponible garde aussi le fil.
  fireEvent.click(await bouton("Envoyer et passer au suivant"));
  fireEvent.click(
    await vue.findByRole("button", { name: "Envoyer sans objet" }),
  );
  await within(await vue.findByRole("article")).findByText(
    "La confirmation de l’envoi est indisponible.",
  );
  expect(envois()).toHaveLength(2);
  await surLeFil("Objet plan");
  expect(await position()).toBe("1 sur 3");
  // Ignorer passe au suivant sans retirer la réponse soumise.
  fireEvent.click(await bouton("Ignorer"));
  await surLeFil("Objet devis");
  expect([...serveur.brouillons.values()].map((b) => b.origine?.fil)).toContain(
    "1/plan",
  );
  // Confirmé, un envoi sans objet passe au suivant.
  fireEvent.click(await bouton("Envoyer et passer au suivant"));
  fireEvent.click(
    await vue.findByRole("button", { name: "Envoyer sans objet" }),
  );
  await surLeFil("Objet sortie");
  expect(envois()[2].corps).toMatchObject({
    confirmer_sans_objet: true,
    sortir_de_la_pile: true,
  });
});

it("envoie et passe au suivant par Ctrl ou Cmd + Entrée quand la boîte le permet", async () => {
  preferences = { format: "texte", raccourci_envoi: true };
  const erreurs = vi.spyOn(console, "error");
  onTestFinished(() => erreurs.mockRestore());
  const { envois, position, surLeFil, zone } = ouvrir();
  const premiere = await zone();
  await waitFor(() => expect(document.activeElement).toBe(premiere));
  fireEvent.input(premiere, { target: { value: "Entendu." } });
  await waitFor(() =>
    expect(fireEvent.keyDown(window, { key: "Enter", metaKey: true })).toBe(
      false,
    ),
  );
  await surLeFil("Objet devis");
  expect(await position()).toBe("2 sur 3");
  expect(envois().map((d) => d.corps?.sortir_de_la_pile)).toEqual([true]);
  // Le corps du fil suivant prend le focus.
  const suivante = await zone();
  await waitFor(() => expect(document.activeElement).toBe(suivante));
  expect(erreurs).not.toHaveBeenCalled();
});

it("annonce une pile vide, et une pile indisponible qui se relit", async () => {
  const vide = ouvrir();
  vide.serveur.pile = [];
  expect(await vide.position()).toBe(
    "Aucun fil n’attend dans « Répondre plus tard ».",
  );
  expect(
    vide.vue
      .getByRole("link", { name: "Revenir à la pile" })
      .getAttribute("href"),
  ).toBe("/repondre-plus-tard");
  expect(vide.vue.queryByRole("article")).toBeNull();
  // La page d’une pile vide ne propose pas de répondre à la suite.
  fireEvent.click(vide.vue.getByRole("link", { name: "Revenir à la pile" }));
  await vide.vue.findByRole("heading", {
    level: 1,
    name: "Répondre plus tard",
  });
  expect(
    vide.vue.queryByRole("link", { name: "Répondre à la suite" }),
  ).toBeNull();
  vide.vue.unmount();
  const panne = ouvrir();
  panne.serveur.lecturesPile.push(new Response(null, { status: 503 }));
  const alerte = await panne.vue.findByRole("alert");
  expect(alerte.textContent).toBe(
    "La pile « Répondre plus tard » est indisponible. Réessayer",
  );
  fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }));
  await panne.surLeFil("Objet plan");
  expect(await panne.position()).toBe("1 sur 3");
});

it("parcourt toutes les pages de la pile avant de la figer, ou garde celles lues", async () => {
  const lignes = FILS.map((f) => ({
    ...ligne(f.id, f.date, false),
    objet: f.objet,
  }));
  const reponse = (fils: typeof lignes, curseur: string | null) =>
    Response.json({
      ...page(fils, curseur),
      compte: 3,
      vue: "repondre_plus_tard",
      total: 3,
    });
  const complete = ouvrir();
  complete.serveur.lecturesPile.push(
    reponse([lignes[0]], "deux"),
    reponse([lignes[1]], "trois"),
    reponse([lignes[2]], null),
  );
  await complete.surLeFil("Objet plan");
  expect(await complete.position()).toBe("1 sur 3");
  expect(
    complete.serveur.demandes
      .filter((d) => d.chemin.startsWith("/views/repondre_plus_tard"))
      .map((d) => d.chemin),
  ).toEqual([
    "/views/repondre_plus_tard",
    "/views/repondre_plus_tard?curseur=deux",
    "/views/repondre_plus_tard?curseur=trois",
  ]);
  complete.vue.unmount();
  // Une page suivante indisponible n’empêche pas de parcourir les fils déjà lus.
  const partielle = ouvrir();
  partielle.serveur.lecturesPile.push(
    reponse([lignes[0], lignes[1]], "trois"),
    new Response(null, { status: 503 }),
  );
  await partielle.surLeFil("Objet plan");
  expect(await partielle.position()).toBe("1 sur 2");
});

it("passe ou quitte un fil illisible, sans réponse à préparer", async () => {
  const { vue, serveur, ecritures, position, surLeFil, bouton } = ouvrir();
  serveur.filsEnPanne.add("1/plan");
  serveur.fils.set("1/devis", []);
  // L’ouverture du premier fil s’annonce jusqu’à la réponse du serveur.
  let repondre!: () => void;
  const lecture = new Promise<void>((resolve) => {
    repondre = resolve;
  });
  serveur.retenir = (d) =>
    d.chemin === "/threads/1%2Fplan" ? lecture : undefined;
  await surLeFil("Objet plan");
  const premier = await vue.findByRole("article");
  expect((await within(premier).findByRole("status")).textContent).toBe(
    "Ouverture du fil…",
  );
  expect(within(premier).queryByRole("alert")).toBeNull();
  repondre();
  expect((await within(premier).findByRole("alert")).textContent).toBe(
    "Ce fil est indisponible.",
  );
  expect(within(premier).queryByRole("status")).toBeNull();
  fireEvent.click(await bouton("Ignorer"));
  await surLeFil("Objet devis");
  expect(await position()).toBe("2 sur 3");
  await within(await vue.findByRole("article")).findByText(
    "Ce fil est indisponible.",
  );
  fireEvent.click(await bouton("Quitter"));
  await waitFor(() =>
    expect(window.location.pathname).toBe("/repondre-plus-tard"),
  );
  expect(ecritures().filter((d) => d.chemin.endsWith("/reply"))).toEqual([]);
});

it("reste sur le fil quand son brouillon ne peut pas être gardé", async () => {
  const { vue, serveur, position, surLeFil, zone, bouton } = ouvrir();
  await zone();
  serveur.ecrituresEnPanne = true;
  fireEvent.input(await zone(), { target: { value: "À garder." } });
  fireEvent.click(await bouton("Ignorer"));
  const refus =
    "Ce brouillon n’a pas pu être enregistré. Réessayez avant de quitter ce fil.";
  expect(
    await within(await vue.findByRole("article")).findByText(refus),
  ).toBeTruthy();
  await surLeFil("Objet plan");
  expect(await position()).toBe("1 sur 3");
  // Réessayer retire l’alerte le temps d’enregistrer.
  serveur.ecrituresEnPanne = false;
  let ecrire!: () => void;
  const ecriture = new Promise<void>((resolve) => {
    ecrire = resolve;
  });
  serveur.retenir = (d) => (d.methode === "PUT" ? ecriture : undefined);
  fireEvent.click(await bouton("Quitter"));
  await waitFor(() => expect(vue.queryByText(refus)).toBeNull());
  ecrire();
  await waitFor(() =>
    expect(window.location.pathname).toBe("/repondre-plus-tard"),
  );
  expect([...serveur.brouillons.values()][0].texte).toBe("À garder.");
});

it("attend le brouillon du serveur avant de répondre sur un fil déjà en cache", async () => {
  const [plan] = FILS;
  const cache = lecture.creerLectures(vi.fn());
  cache.fil(plan.id).recevoir([entete(plan, undefined)]);
  const copie = vi.spyOn(lecture, "creerLectures").mockReturnValueOnce(cache);
  onTestFinished(() => copie.mockRestore());
  const { serveur, zone, surLeFil, ecritures } = ouvrir();
  serveur.brouillons.set("recent", {
    ...prepare("recent", plan),
    version: 2,
    texte: "Réponse récente",
  });
  await surLeFil(plan.objet);
  expect((await zone()).value).toBe("Réponse récente");
  expect(ecritures().filter((d) => d.chemin.endsWith("/reply"))).toEqual([]);
});

it("reprend la réponse commencée la plus récente du fil, sinon répond à sa dernière lettre", async () => {
  const { serveur, ecritures, surLeFil, zone, bouton } = ouvrir();
  const [plan, devis] = FILS;
  // Trois réponses commencées dans le premier fil, puis une lettre plus récente, sans réponse.
  const commencees = ["1-1-0", "1-1-1", "1-1-2"].map((lettre, rang) => ({
    ...plan,
    lettre,
    date: MIDI + 280 + rang * 5,
  }));
  serveur.fils.set(plan.id, [...commencees, plan]);
  for (const [rang, lettre] of commencees.entries()) {
    const id = `commencee-${rang + 1}`;
    serveur.brouillons.set(id, {
      ...prepare(id, lettre),
      version: 2,
      texte: `Réponse ${rang + 1}`,
    });
  }
  // Le deuxième fil compte aussi une lettre plus ancienne, sans réponse.
  serveur.fils.set(devis.id, [
    { ...devis, lettre: "1-1-6", date: MIDI + 150 },
    devis,
  ]);
  await surLeFil("Objet plan");
  expect((await zone()).value).toBe("Réponse 3");
  fireEvent.click(await bouton("Ignorer"));
  await surLeFil("Objet devis");
  await zone();
  expect(
    ecritures()
      .filter((d) => d.chemin.endsWith("/reply"))
      .map((d) => d.chemin),
  ).toEqual(["/messages/1-1-4/reply"]);
});

it("ne propose d’envoyer la réponse qu’une fois préparée", async () => {
  const { vue, serveur, bouton } = ouvrir();
  let preparer!: () => void;
  const preparation = new Promise<void>((resolve) => {
    preparer = resolve;
  });
  serveur.retenir = (d) =>
    d.chemin.endsWith("/reply") ? preparation : undefined;
  const fil = await vue.findByRole("article");
  await within(fil).findByText("Préparation de la réponse…");
  expect(
    within(fil).queryByRole("button", { name: "Envoyer et passer au suivant" }),
  ).toBeNull();
  preparer();
  await bouton("Envoyer et passer au suivant");
});

it("garde à l’écran un fil dont la réponse attend déjà en file", async () => {
  // Une visite précédente a soumis la réponse au premier fil, toujours en file.
  sessionStorage.setItem(
    "pli.envoi.3.soumise",
    JSON.stringify({
      id: "soumise",
      version: 2,
      operation: "op-soumise",
      sansObjet: false,
      sortirDeLaPile: true,
    }),
  );
  const { vue, serveur, position, surLeFil, bouton } = ouvrir();
  serveur.brouillons.set("soumise", {
    ...prepare("soumise", FILS[0]),
    version: 2,
  });
  const fil = await vue.findByRole("article");
  await within(fil).findByText("Envoi en attente…");
  expect(fil.isConnected).toBe(true);
  expect(await position()).toBe("1 sur 3");
  expect(
    within(fil).queryByRole("button", { name: "Envoyer et passer au suivant" }),
  ).toBeNull();
  fireEvent.click(await bouton("Ignorer"));
  await surLeFil("Objet devis");
  expect(await position()).toBe("2 sur 3");
  expect(serveur.brouillons.has("soumise")).toBe(true);
});

it("propose de répondre à la suite depuis la page de la pile, une fois lue", async () => {
  const { vue, serveur } = ouvrir("/repondre-plus-tard");
  serveur.lecturesPile.push(new Response(null, { status: 503 }));
  const alerte = await vue.findByText("Les fils sont indisponibles.", {
    exact: false,
  });
  expect(vue.queryByRole("link", { name: "Répondre à la suite" })).toBeNull();
  fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }));
  expect(
    (
      await vue.findByRole("link", { name: "Répondre à la suite" })
    ).getAttribute("href"),
  ).toBe("/repondre-plus-tard/a-la-suite");
});

const PILE = "/repondre-plus-tard";
const COMMUNE = `${PILE}?ensemble`;
const nomEnvoi = { name: "Envoyer" };

it("n’ouvre que les cartes proches et ne prépare que les réponses saisies", async () => {
  vi.stubGlobal("IntersectionObserver", Veille);
  const { vue, serveur, ecritures, envois } = ouvrir(PILE);
  const article = await vue.findByRole("article", { name: "Objet plan" });
  const carte = within(article);
  croiser(article, false);
  expect(carte.queryByRole("alert")).toBeNull();
  expect(carte.getByText("Ouverture du fil…")).toBeTruthy();
  expect(carte.queryByRole("textbox")).toBeNull();
  expect(
    serveur.demandes.filter((d) => d.chemin.startsWith("/threads/")),
  ).toHaveLength(0);
  croiser(article, true);
  const zone = await carte.findByRole("textbox", { name: "Votre réponse" });
  const envoyer = carte.getByRole("button", nomEnvoi) as HTMLButtonElement;
  expect(envoyer.disabled).toBe(true);
  expect(vue.getAllByRole("textbox")).toHaveLength(1);
  expect(ecritures()).toHaveLength(0);
  expect(article.querySelector("time")?.dateTime).toBe(
    new Date(FILS[0].date * 1000).toISOString(),
  );
  expect(carte.getByText("Léa").title).toBe(FILS[0].adresse);
  fireEvent.input(zone, { target: { value: "Oui" } });
  fireEvent.input(zone, { target: { value: "Oui, demain !" } });
  await waitFor(() => expect(envoyer.disabled).toBe(false));
  expect(carte.queryByText(/Réponse à/)).toBeNull();
  expect(ecritures().map((d) => d.chemin)).toEqual(["/messages/1-1-3/reply"]);
  fireEvent.input(zone, { target: { value: " " } });
  await waitFor(() => expect(envoyer.disabled).toBe(true));
  fireEvent.input(zone, { target: { value: "À demain !" } });
  await waitFor(() => expect(envoyer.disabled).toBe(false));
  fireEvent.click(envoyer);
  await waitFor(() => expect(envois()).toHaveLength(1));
  expect(envois()[0].corps).toMatchObject({
    sortir_de_la_pile: true,
    confirmer_sans_objet: false,
  });
  const [b] = [...serveur.brouillons.values()];
  expect(b.texte).toBe("À demain !\n\nLéa a écrit :\n> Texte");
  expect(b.html).toBe("");
  expect(b.destinataires.to).toEqual([
    { address: FILS[0].adresse, name: "Léa" },
  ]);
  await waitFor(() => expect(carte.queryByRole("textbox")).toBeNull());
});

it("récupère les lettres et la rédaction en panne, puis garde le texte en cas de refus", async () => {
  const { serveur, vue, envois } = ouvrir(PILE);
  serveur.filsEnPanne.add("1/plan");
  serveur.echecsPreparation.add("1/plan");
  serveur.echecsCorps.add("/messages/1-1-4");
  serveur.adresses.set("1/plan", "autre@recette.test");
  serveur.sansObjet = true;
  serveur.envois.push(
    Response.json({ id: "envoi", etat: "refuse" }, { status: 202 }),
  );
  const carte = within(await vue.findByRole("article", { name: "Objet plan" }));
  await carte.findByRole("alert");
  serveur.filsEnPanne.clear();
  fireEvent.click(carte.getByRole("button", { name: "Réessayer" }));
  const zone = await carte.findByRole("textbox");
  await vue.findByText(/Lettre indisponible/);
  fireEvent.input(zone, { target: { value: "À bientôt" } });
  await carte.findByText(/n’a pas pu être préparée/);
  serveur.echecsPreparation.clear();
  fireEvent.click(carte.getByRole("button", { name: "Réessayer" }));
  await carte.findByText(/Réponse à autre@/);
  fireEvent.click(carte.getByRole("button", nomEnvoi));
  const confirmer = await carte.findByRole("button", {
    name: "Envoyer sans objet",
  });
  expect(envois()).toHaveLength(0);
  fireEvent.click(confirmer);
  await carte.findByText(/refusé l’envoi/);
  expect(envois()[0].corps).toMatchObject({ confirmer_sans_objet: true });
  expect(
    ((await carte.findByRole("textbox")) as HTMLTextAreaElement).value,
  ).toBe("À bientôt");
});

it("reprend le brouillon de la bonne lettre et échappe la nouvelle réponse en HTML", async () => {
  const { serveur, vue } = ouvrir(PILE);
  const b = {
    ...prepare("en-cours", FILS[0]),
    version: 2,
    texte: "Rendez-vous lundi.",
  };
  serveur.brouillons.set(b.id, b);
  serveur.fils.set("1/plan", [FILS[0], FILS[1]]);
  preferences.format = "html";
  const carte = within(await vue.findByRole("article", { name: "Objet plan" }));
  await carte.findByDisplayValue(b.texte);
  await carte.findByText(/Réponse à lea@/);
  const sortie = within(
    await vue.findByRole("article", { name: "Objet sortie" }),
  );
  const zone = await sortie.findByRole("textbox");
  fireEvent.input(zone, { target: { value: "<Oui> & non" } });
  await waitFor(
    () =>
      expect(
        [...serveur.brouillons.values()].find((d) => d.id !== b.id)?.html,
      ).toBe("&lt;Oui&gt; &amp; non"),
    { timeout: 2500 },
  );
  expect(serveur.brouillons.get(b.id)).toEqual(b);
  fireEvent.click(sortie.getByRole("button", { name: "Objet sortie" }));
  await waitFor(() => expect(location.pathname).toContain("/fil/"));
});

async function reponseCommune(vue: ReturnType<typeof ouvrir>["vue"]) {
  const zone = await vue.findByRole("textbox", { name: "Votre réponse" });
  const envoyer = vue.getByRole("button", {
    name: "Envoyer à tous",
  }) as HTMLButtonElement;
  expect(envoyer.disabled).toBe(true);
  zone.innerHTML = "<b>Merci</b>";
  Object.defineProperty(zone, "innerText", {
    value: "Merci",
    configurable: true,
  });
  fireEvent.input(zone);
  await waitFor(() => expect(envoyer.disabled).toBe(false));
  return envoyer;
}

it("écarte et réintègre les fils, puis répond séparément aux seuls fils retenus", async () => {
  const { serveur, vue, envois } = ouvrir(COMMUNE);
  const envoyer = await reponseCommune(vue);
  const format = vue.getByRole("button", { name: "Mise en forme" });
  expect(format.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(format);
  await waitFor(() => expect(format.getAttribute("aria-pressed")).toBe("true"));
  const pieces = vue.container.querySelector(
    "input[type=file]",
  ) as HTMLInputElement;
  fireEvent.change(pieces, {
    target: {
      files: [new File(["texte"], "note.txt"), new File(["pdf"], "devis.pdf")],
    },
  });
  fireEvent.click(await vue.findByRole("button", { name: /note.txt/ }));
  await waitFor(() =>
    expect(vue.queryByRole("button", { name: /note.txt/ })).toBeNull(),
  );
  fireEvent.click(vue.getByRole("button", { name: /devis.pdf/ }));
  await waitFor(() =>
    expect(vue.queryByRole("button", { name: /devis.pdf/ })).toBeNull(),
  );
  for (const b of vue.getAllByRole("button", { name: "Écarter" }))
    fireEvent.click(b);
  await vue.findByText(/Réintégrez au moins/);
  expect(envoyer.disabled).toBe(true);
  const [plan, , sortie] = vue.getAllByRole("button", { name: "Réintégrer" });
  fireEvent.click(plan);
  fireEvent.click(sortie);
  await waitFor(() => expect(envoyer.disabled).toBe(false));
  expect(serveur.brouillons.size).toBe(0);
  fireEvent.click(envoyer);
  await waitFor(() => expect(envois()).toHaveLength(2));
  expect(envois().map((d) => d.corps?.sortir_de_la_pile)).toEqual([true, true]);
  expect(vue.queryByText("Fils écartés")).toBeNull();
  expect(vue.queryByRole("button", { name: "Envoyer à tous" })).toBeNull();
  expect(
    [...serveur.brouillons.values()].map((d) => d.destinataires.to[0].address),
  ).toEqual([FILS[0].adresse, FILS[2].adresse]);
  const [lea, bob] = [...serveur.brouillons.values()];
  expect(lea.texte).toBe("Merci\n\nLéa a écrit :\n> Texte");
  expect(bob.html).toBe(
    "<b>Merci</b><br><br>bob@recette.test a écrit :<br>&gt; Texte",
  );
  await vue.findByText("2 sur 2");
});

it("ne répond jamais à l’aveugle si un destinataire ou le dernier message change", async () => {
  const { serveur, vue, envois } = ouvrir(COMMUNE);
  serveur.adresses.set("1/plan", "equipe@recette.test");
  serveur.fils.set("1/devis", [FILS[1], FILS[2]]);
  serveur.filsEnPanne.add("1/sortie");
  fireEvent.click(await reponseCommune(vue));
  await vue.findByText("3 sur 3");
  expect(vue.getAllByText(/Ce fil a changé/)).toHaveLength(2);
  expect(envois()).toEqual([]);
  const confirmer = await vue.findByRole("button", {
    name: "Envoyer · equipe@recette.test",
  });
  fireEvent.click(confirmer);
  await waitFor(() => expect(envois()).toHaveLength(1));
  await waitFor(() =>
    expect(vue.queryByText(/L’adresse de réponse diffère/)).toBeNull(),
  );
  expect(vue.getByText("3 sur 3")).toBeTruthy();
  const [b] = [...serveur.brouillons.values()];
  expect(b.destinataires.to.map((d) => d.address)).toEqual([
    "equipe@recette.test",
  ]);
});
it("isole les erreurs de chaque réponse commune et demande de confirmer l’objet vide", async () => {
  const { serveur, vue, envois } = ouvrir(COMMUNE);
  serveur.adresses.set("1/plan", "");
  serveur.echecsPreparation.add("1/devis");
  serveur.sansObjet = true;
  serveur.envois.push(
    Response.json({ id: "envoi", etat: "refuse" }, { status: 202 }),
  );
  fireEvent.click(await reponseCommune(vue));
  await vue.findByText("3 sur 3");
  expect(vue.queryByText("Préparation de la réponse…")).toBeNull();
  await vue.findByText(/au moins un destinataire/);
  await vue.findByText(/n’a pas pu être préparée/);
  expect(envois()).toEqual([]);
  fireEvent.click(
    await vue.findByRole("button", { name: "Envoyer sans objet" }),
  );
  await vue.findByText(/refusé l’envoi/);
  expect(envois()).toHaveLength(1);
  expect(envois()[0].corps).toMatchObject({
    sortir_de_la_pile: true,
    confirmer_sans_objet: true,
  });
});
it("signale le brouillon non enregistré et poursuit après une annulation ou un refus", async () => {
  const { serveur, vue, envois } = ouvrir(COMMUNE);
  serveur.envois.push(
    ...["annule", "refuse"].map((etat) =>
      Response.json({ id: etat, etat }, { status: 202 }),
    ),
  );
  serveur.retenir = (d) => {
    if (d.chemin.endsWith("1-1-5/reply")) serveur.ecrituresEnPanne = true;
    return undefined;
  };
  fireEvent.click(await reponseCommune(vue));
  await vue.findByText("3 sur 3");
  expect(envois()).toHaveLength(2);
  await vue.findByText(/refusé l’envoi/);
  await vue.findByText(/doit être enregistré/);
  await vue.findByText(/Annulé/);
});
it("garde un accès à la liste et au parcours à la suite au pied des cartes", async () => {
  const { vue } = ouvrir(PILE);
  const lien = await vue.findByRole("link", { name: "Afficher en liste" });
  expect(
    (
      await vue.findByRole("link", { name: "Répondre à la suite" })
    ).getAttribute("href"),
  ).toBe(ROUTE);
  fireEvent.click(lien);
  await waitFor(() => expect(location.search).toBe("?liste"));
  await waitFor(() => expect(vue.queryAllByRole("article")).toHaveLength(0));
  await vue.findByText("Objet devis");
});

function lotPile(index: number, suite: string | null = null) {
  const f = FILS[index];
  return Response.json({
    ...page([{ ...ligne(f.id, f.date, false), objet: f.objet }], suite),
    compte: 3,
    vue: "repondre_plus_tard",
    total: 3,
  });
}
it("attend toutes les pages avant de proposer les destinataires, même après un incident", async () => {
  const { serveur, vue } = ouvrir(COMMUNE);
  serveur.lecturesPile.push(
    lotPile(0, "deux"),
    new Response(null, { status: 503 }),
    lotPile(1, "trois"),
    lotPile(2),
  );
  const erreur = await vue.findByText("Les fils suivants sont indisponibles.");
  expect(vue.queryByText("Chargement de la pile…")).toBeNull();
  expect(vue.queryByRole("listitem")).toBeNull();
  fireEvent.click(within(erreur).getByRole("button", { name: "Réessayer" }));
  await waitFor(() =>
    expect(vue.getAllByRole("button", { name: "Écarter" })).toHaveLength(3),
  );
  expect(serveur.brouillons.size).toBe(0);
});
it("charge les pages suivantes à l’approche du bas et par le bouton", async () => {
  const { serveur, vue } = ouvrir(PILE);
  serveur.lecturesPile.push(
    new Response(null, { status: 503 }),
    lotPile(0, "deux"),
    lotPile(1, "trois"),
    lotPile(2),
  );
  const erreur = await vue.findByText("Les fils sont indisponibles.");
  expect(vue.queryByText("Chargement de la pile…")).toBeNull();
  fireEvent.click(within(erreur).getByRole("button", { name: "Réessayer" }));
  const suite = await vue.findByRole("button", {
    name: "Afficher les fils suivants",
  });
  const zone = vue.getByRole("main");
  const lectures = () =>
    serveur.demandes.filter((d) => d.chemin.includes("curseur"));
  Object.defineProperties(zone, {
    scrollHeight: { value: 1900 },
    clientHeight: { value: 700 },
  });
  zone.scrollTop = 600;
  fireEvent.scroll(zone);
  expect(lectures()).toHaveLength(0);
  zone.scrollTop = 650;
  fireEvent.scroll(zone);
  await vue.findByText("Objet devis");
  expect(lectures()).toHaveLength(1);
  fireEvent.click(suite);
  await vue.findByText("Objet sortie");
  expect(lectures()).toHaveLength(2);
  expect(
    vue.queryByRole("button", { name: "Afficher les fils suivants" }),
  ).toBeNull();
});
it("ne propose aucun envoi si la pile est vide", async () => {
  const { serveur, vue } = ouvrir(PILE);
  serveur.pile = [];
  await vue.findByText(/Aucun fil n’attend/);
  expect(vue.queryByRole("link", { name: /même réponse/ })).toBeNull();
  expect(vue.queryByRole("link", { name: "Répondre à la suite" })).toBeNull();
});

it("présente la dernière lettre, son adresse de secours et le lien vers ses pièces jointes", async () => {
  const { serveur, vue } = ouvrir(PILE);
  let continuer!: () => void;
  const attente = new Promise<void>((r) => {
    continuer = r;
  });
  serveur.pile = ["1/plan"];
  serveur.fils.set("1/plan", [FILS[0], FILS[2]]);
  serveur.avecPiece.add("/messages/1-1-5");
  serveur.retenir = (d) =>
    d.chemin === "/messages/1-1-5" ? attente : undefined;
  const carte = within(await vue.findByRole("article"));
  await carte.findByText("bob@recette.test");
  await carte.findByText("Chargement du message…");
  continuer();
  await carte.findByTitle("Contenu du message");
  fireEvent.click(await carte.findByRole("button", { name: "Ouvrir le fil" }));
  await waitFor(() => expect(location.pathname).toContain("/fil/"));
});

it("garde la carte en chargement, puis retrouve la plus récente de deux réponses HTML", async () => {
  const { serveur, vue } = ouvrir(PILE);
  serveur.pile = ["1/plan"];
  serveur.fils.set("1/plan", [FILS[0], FILS[1]]);
  for (const f of FILS.slice(0, 2)) {
    serveur.brouillons.set(f.id, {
      ...prepare(f.id, f),
      version: 2,
      format: "html",
      html: `<p>Réponse à ${f.nom}</p>`,
    });
  }
  let continuer!: () => void;
  const attente = new Promise<void>((r) => {
    continuer = r;
  });
  serveur.retenir = (d) =>
    d.chemin.startsWith("/threads/") ? attente : undefined;
  const carte = within(await vue.findByRole("article"));
  await carte.findByText("Ouverture du fil…");
  expect(carte.queryByRole("alert")).toBeNull();
  continuer();
  await carte.findByText("Noa");
  const zone = await carte.findByRole("textbox");
  expect(zone.textContent).toBe("Réponse à Noa");
  expect(carte.queryByRole("toolbar")).toBeNull();
});

it("laisse la réponse modifiable si le serveur ne peut pas conserver la saisie", async () => {
  const { vue, serveur, envois } = ouvrir(PILE);
  serveur.ecrituresEnPanne = true;
  const carte = within(
    await vue.findByRole("article", { name: "Objet devis" }),
  );
  fireEvent.input(await carte.findByRole("textbox"), {
    target: { value: "Oui" },
  });
  const bouton = carte.getByRole("button", nomEnvoi) as HTMLButtonElement;
  await waitFor(() => expect(bouton.disabled).toBe(false));
  fireEvent.click(bouton);
  await carte.findByText(/doit être enregistré/);
  expect((carte.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Oui");
  expect(envois()).toEqual([]);
});

it("ouvre le formulaire commun en haut sans réafficher le lien ni démarrer de réponse après son départ", async () => {
  vi.stubGlobal("IntersectionObserver", Veille);
  const { vue, serveur, ecritures } = ouvrir(PILE);
  const lien = await vue.findByRole("link", { name: /même réponse/ });
  const main = vue.getByRole("main");
  main.scrollTop = 1150;
  fireEvent.click(lien);
  const envoyer = await reponseCommune(vue);
  expect(main.scrollTop).toBe(0);
  expect(vue.queryByRole("link", { name: /même réponse/ })).toBeNull();
  let continuer!: () => void;
  const attente = new Promise<void>((r) => {
    continuer = r;
  });
  let demandee = false;
  serveur.retenir = (d) => {
    if (d.chemin.startsWith("/threads/")) {
      demandee = true;
      return attente;
    }
  };
  fireEvent.click(envoyer);
  await waitFor(() => expect(demandee).toBe(true));
  vue.unmount();
  continuer();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(ecritures().map((d) => d.chemin)).toEqual([]);
});

it.each([true, false])(
  "attend le transfert complet avant l’envoi commun, incident de pièce jointe %s",
  async (panne) => {
    const { vue, serveur, envois } = ouvrir(COMMUNE);
    serveur.pile = ["1/plan"];
    serveur.pannePiece = panne;
    const envoyer = await reponseCommune(vue);
    let terminer!: () => void;
    const transfert = new Promise<void>((r) => {
      terminer = r;
    });
    let transfertEnCours = false;
    serveur.retenir = (d) => {
      if (d.chemin.endsWith("/attachments")) {
        transfertEnCours = true;
        return transfert;
      }
    };
    const fichier = vue.container.querySelector(
      "input[type=file]",
    ) as HTMLInputElement;
    fireEvent.change(fichier, {
      target: {
        files: [new File(["test"], "texte.txt", { type: "text/plain" })],
      },
    });
    await vue.findByRole("button", { name: /texte.txt/ });
    fireEvent.click(envoyer);
    await waitFor(() => expect(transfertEnCours).toBe(true));
    expect(envois()).toHaveLength(0);
    expect(vue.queryByText(/pièces jointes incomplètes/)).toBeNull();
    terminer();
    await vue.findByText("1 sur 1");
    if (panne) {
      await vue.findByText(/pièces jointes incomplètes/);
      expect(vue.queryByText("Préparation de la réponse…")).toBeNull();
      expect(envois()).toEqual([]);
    } else expect(envois()).toHaveLength(1);
  },
);

it("depuis la liste de la pile, attend les fils avant de proposer de répondre à la suite", async () => {
  const { vue, serveur } = ouvrir("/repondre-plus-tard?liste");
  serveur.lecturesPile.push(new Response(null, { status: 503 }));
  const alerte = await vue.findByRole("alert");
  const suite = { name: "Répondre à la suite" };
  expect(vue.queryByRole("link", suite)).toBeNull();
  fireEvent.click(within(alerte).getByRole("button", { name: "Réessayer" }));
  await vue.findByText("Objet devis");
  expect(vue.getByRole("link", suite).getAttribute("href")).toBe(ROUTE);
});
