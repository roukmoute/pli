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
import App from "../App";
import type { Brouillon } from "../sync/brouillons-api";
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
let preferences: PreferencesRedaction;
beforeEach(() => {
  preferences = { format: "texte", raccourci_envoi: false };
});
afterEach(() => {
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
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
      const corps = init?.body ? JSON.parse(String(init.body)) : undefined;
      const demande = { methode, chemin, ...(corps && { corps }) };
      serveur.demandes.push(demande);
      await serveur.retenir(demande);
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
          (f) => ({ ...ligne(f.id, f.date, false), objet: f.objet }),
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
      if (/^\/messages\/[^/]+$/.test(chemin))
        return Response.json({
          etat: "disponible",
          version: 1,
          contenu: { html: "<p>Texte</p>", images: [], pieces: [] },
        });
      const preparation = chemin.match(/^\/messages\/([^/]+)\/reply$/);
      if (preparation) {
        const origine = filDe(preparation[1]);
        if (!origine) throw new Error(`Lettre inconnue ${preparation[1]}`);
        const neuf = prepare(corps.id, origine);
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
