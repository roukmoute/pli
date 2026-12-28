import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import receptionVide from "../../tests/reception-vide.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import { formateur } from "../i18n/dates";
import type { Brouillon, Depot } from "../sync/brouillons-api";
import type { Identite, PreferencesRedaction } from "../sync/identites";

ouvrirLesDialogues();
// jsdom ne calcule pas le texte affiché d’un élément.
beforeEach(() => {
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

const A = "0190a1b2-0000-7000-8000-0000000000a1";
const B = "0190a1b2-0000-7000-8000-0000000000b2";
const zoe = { address: "zoe@exemple.test", name: "Zoé Müller" };
const bob = { address: "bob@exemple.test", name: null };
// Midi les 29 et 30 novembre 2025, à l’heure locale : la date affichée ne dépend pas du fuseau.
const LE_29 = new Date(2025, 10, 29, 12).getTime() / 1000;
const LE_30 = new Date(2025, 10, 30, 12).getTime() / 1000;

function brouillon(id: string, objet: string, depot: Depot = "depose") {
  return {
    id,
    version: 3,
    identite: "noa@recette.test",
    nom_identite: "",
    format: "html",
    destinataires: { to: [zoe], cc: [bob], bcc: [] },
    objet,
    texte: "Bonjour Zoé",
    html: "<p>Bonjour <b>Zoé</b></p>",
    modifie: LE_29,
    depot,
    en_reponse_a: null,
    references: [],
    origine: null,
    pieces_reprises: [],
    pieces: [],
  } satisfies Brouillon;
}

interface Demande {
  methode: string;
  chemin: string;
  corps?: unknown;
}

// Faux serveur : il garde les brouillons enregistrés et note chaque demande.
function ouvrir(
  route: string,
  connus: Brouillon[] = [],
  reglages: { identites?: Identite[]; preferences?: PreferencesRedaction } = {},
) {
  window.history.replaceState(null, "", route);
  const serveur = {
    brouillons: new Map(connus.map((connu) => [connu.id, connu])),
    demandes: [] as Demande[],
    /** Dossiers annoncés par la messagerie. */
    dossiers: [] as object[],
    /** Dépôt annoncé à l’enregistrement, puis à chaque relecture. */
    depots: [] as Depot[],
    /** Statut HTTP de la prochaine réponse, par méthode. */
    pannes: {} as Record<string, number | undefined>,
    /** Reçu que rend la demande d’envoi, puis chaque relecture. */
    envoi: { etat: "classe" } as Record<string, unknown>,
    retenue: Promise.resolve(),
    /** Identités et préférences de rédaction de la boîte. */
    identites: reglages.identites ?? [
      {
        id: 3,
        nom: "",
        adresse: "noa@recette.test",
        signature: { texte: "", html: "" },
        par_defaut: true,
      },
    ],
    preferences: reglages.preferences ?? {
      format: "html",
      raccourci_envoi: false,
    },
  };
  const refuser = (methode: string) => {
    const statut = serveur.pannes[methode];
    serveur.pannes[methode] = undefined;
    return statut
      ? Response.json({ code: "panne", message: "Panne." }, { status: statut })
      : undefined;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const chemin = String(url).replace("/api/v1", "");
      const methode = init?.method || "GET";
      if (chemin === "/session")
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      if (chemin === "/views/reception") return Response.json(receptionVide);
      if (chemin === "/folders")
        return Response.json({ folders: serveur.dossiers });
      if (chemin === "/identities")
        return Response.json({ identites: serveur.identites });
      if (chemin === "/compose-preferences")
        return Response.json(serveur.preferences);
      if (chemin.startsWith("/sends/")) {
        serveur.demandes.push({ methode, chemin });
        const id = chemin.split("/")[2];
        return Response.json(
          chemin.endsWith("/cancel")
            ? { id, etat: "annule" }
            : { id, ...serveur.envoi },
        );
      }
      if (!chemin.startsWith("/drafts"))
        throw new Error(`Route inattendue ${methode} ${chemin}`);
      const corps = init?.body ? JSON.parse(String(init.body)) : undefined;
      serveur.demandes.push({ methode, chemin, ...(corps && { corps }) });
      await serveur.retenue;
      const refus = refuser(methode);
      if (refus) return refus;
      if (methode === "POST" && chemin.endsWith("/send")) {
        return Response.json(
          { id: corps.operation, ...serveur.envoi },
          { status: 202 },
        );
      }
      if (chemin === "/drafts")
        return Response.json({
          brouillons: [...serveur.brouillons.values()].map(
            ({ texte, html: _html, identite: _identite, ...resume }) => ({
              ...resume,
              extrait: texte,
            }),
          ),
        });
      const id = chemin.slice("/drafts/".length);
      const connu = serveur.brouillons.get(id);
      if (methode === "DELETE") {
        serveur.brouillons.delete(id);
        return new Response(null, { status: 204 });
      }
      if (methode === "PUT") {
        const { version_attendue: version, ...contenu } = corps;
        serveur.brouillons.set(id, {
          ...brouillon(id, ""),
          ...contenu,
          version: version + 1,
          depot: serveur.depots.shift() || "depose",
        });
      } else if (!connu) {
        return Response.json(
          { code: "brouillon_introuvable", message: "Introuvable." },
          { status: 404 },
        );
      } else if (serveur.depots.length) {
        serveur.brouillons.set(id, {
          ...connu,
          depot: serveur.depots.shift() as Depot,
        });
      }
      return Response.json(serveur.brouillons.get(id));
    }),
  );
  const view = render(() => <App />);
  const champ = (nom: string) => view.getByLabelText(nom) as HTMLInputElement;
  const saisir = async (nom: string, adresse: string) => {
    champ(nom).value = adresse;
    fireEvent.keyDown(champ(nom), { key: "Enter" });
    await view.findByRole("button", { name: `Corriger ${adresse}` });
  };
  const corps = () =>
    view.findByRole("textbox", { name: "Contenu du message" });
  const ecrire = async (html: string) => {
    const zone = await corps();
    zone.innerHTML = html;
    fireEvent.input(zone);
  };
  const objet = () =>
    view.getByRole("textbox", { name: "Objet" }) as HTMLInputElement;
  const etiquettes = (nom: string) =>
    within(view.getByRole("list", { name: `Destinataires ${nom}` }))
      .queryAllByRole("listitem")
      .map((ligne) => ligne.textContent);
  const ecritures = () =>
    serveur.demandes.filter((demande) => demande.methode !== "GET");
  return {
    view,
    serveur,
    champ,
    saisir,
    corps,
    ecrire,
    objet,
    etiquettes,
    ecritures,
  };
}

it("écrit un message, corrige une adresse puis l’enregistre par Ctrl+S", async () => {
  const { view, serveur, champ, saisir, ecrire, objet, ecritures } =
    ouvrir("/ecrire");
  await view.findByRole("heading", { name: "Écrire" });
  // Le focus initial va au destinataire.
  await waitFor(() => expect(document.activeElement).toBe(champ("À")));
  expect(view.queryByRole("button", { name: "Supprimer le brouillon" })).toBe(
    null,
  );
  fireEvent.paste(champ("À"), {
    clipboardData: {
      getData: () => '"Zoé Müller" <zoe@exemple.test>, bob@',
    },
  });
  fireEvent.click(await view.findByRole("button", { name: "Corriger bob@" }));
  const correction = (await view.findByRole("textbox", {
    name: "Corriger bob@",
  })) as HTMLInputElement;
  correction.value = "bob@exemple.test";
  fireEvent.keyDown(correction, { key: "Enter" });
  await view.findByRole("button", { name: "Corriger bob@exemple.test" });
  // Comme chez HEY, Cc et Cci attendent « Cc/Cci », qui donne le focus à Cc.
  expect(view.queryByLabelText("Cc")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Cc/Cci" }));
  await waitFor(() => expect(document.activeElement).toBe(champ("Cc")));
  expect(view.queryByRole("button", { name: "Cc/Cci" })).toBeNull();
  await saisir("Cc", "lea@exemple.test");
  await saisir("Cci", "discret@exemple.test");
  fireEvent.input(objet(), { target: { value: "Plan d’été" } });
  await ecrire("<ul><li>un</li></ul><blockquote>cité</blockquote>");
  expect(view.queryByText("Modifications non enregistrées")).toBeNull();
  expect(serveur.demandes).toEqual([]);

  // Une touche ordinaire, ou un autre raccourci, n’enregistre rien. Seule, S
  // ouvre la recherche : la touche sans raccourci montre ici l’absence d’effet.
  expect(fireEvent.keyDown(window, { key: "q" })).toBe(true);
  expect(fireEvent.keyDown(window, { key: "b", ctrlKey: true })).toBe(true);
  expect(serveur.demandes).toEqual([]);
  const pages = window.history.length;
  const retenue = reponseRetenue<void>();
  serveur.retenue = retenue.promise;
  serveur.depots = ["en_attente", "depose"];
  expect(fireEvent.keyDown(window, { key: "s", ctrlKey: true })).toBe(false);
  await waitFor(() => expect(ecritures()).toHaveLength(1));
  expect(view.queryByText("Enregistrement…")).toBeNull();
  retenue.resolve();
  await waitFor(() =>
    expect([...serveur.brouillons.values()][0]?.depot).toBe("depose"),
  );
  expect(view.queryByText("Enregistré dans Brouillons")).toBeNull();
  const [{ chemin }] = ecritures();
  const id = chemin.slice("/drafts/".length);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(ecritures()).toEqual([
    {
      methode: "PUT",
      chemin,
      corps: {
        version_attendue: 0,
        destinataires: {
          to: [zoe, bob],
          cc: [{ address: "lea@exemple.test", name: null }],
          bcc: [{ address: "discret@exemple.test", name: null }],
        },
        objet: "Plan d’été",
        texte: "uncité",
        html: "<ul><li>un</li></ul><blockquote>cité</blockquote>",
        // Le nouveau message part de l’identité par défaut de la boîte, en HTML.
        identite: "noa@recette.test",
        format: "html",
      },
    },
  ]);
  // L’adresse désigne désormais le brouillon, que l’on peut supprimer.
  // Elle remplace celle du nouveau message dans l’historique.
  expect(window.location.pathname).toBe(`/ecrire/${id}`);
  expect(window.history.length).toBe(pages);
  view.getByRole("button", { name: "Supprimer le brouillon" });

  // Cmd+S enregistre aussi, à partir de la version acceptée.
  fireEvent.input(objet(), { target: { value: "Plan d’automne" } });
  expect(fireEvent.keyDown(window, { key: "S", metaKey: true })).toBe(false);
  await waitFor(() => expect(ecritures()).toHaveLength(2));
  expect(ecritures()[1].corps).toMatchObject({
    version_attendue: 1,
    objet: "Plan d’automne",
  });
  await waitFor(() =>
    expect(serveur.brouillons.get(id)?.objet).toBe("Plan d’automne"),
  );
});

it("signale les difficultés d’enregistrement", async () => {
  const { view, serveur, objet, ecritures } = ouvrir("/ecrire");
  await view.findByRole("textbox", { name: "Objet" });
  const enregistrer = (texte: string) => {
    fireEvent.input(objet(), { target: { value: texte } });
    fireEvent.click(view.getByRole("button", { name: "Enregistrer" }));
  };
  // Sans saisie, le bouton n’envoie rien.
  fireEvent.click(view.getByRole("button", { name: "Enregistrer" }));
  await new Promise((suite) => setTimeout(suite));
  expect(ecritures()).toEqual([]);
  serveur.pannes.PUT = 503;
  enregistrer("Plan");
  await view.findByText("L’enregistrement a échoué. Réessayez.");
  expect(window.location.pathname).toBe("/ecrire");
  expect(ecritures()).toHaveLength(1);
  serveur.depots = ["sans_dossier"];
  enregistrer("Plan B");
  await waitFor(() =>
    expect([...serveur.brouillons.values()][0]?.depot).toBe("sans_dossier"),
  );
  const commandes = view.getByRole("button", {
    name: "Enregistrer",
  }).parentElement;
  await waitFor(() => expect(commandes?.querySelector("p")).toBeNull());
  serveur.depots = ["refuse"];
  enregistrer("Plan C");
  await view.findByText(
    "Enregistré dans Pli. La messagerie a refusé la copie dans Brouillons.",
  );
  serveur.pannes.PUT = 409;
  enregistrer("Plan D");
  await view.findByText(
    "Ce brouillon a changé ailleurs : cette version n’est pas enregistrée.",
  );
  // La saisie refusée reste à l’écran.
  expect(objet().value).toBe("Plan D");
  expect(ecritures().map((demande) => demande.methode)).toEqual([
    "PUT",
    "PUT",
    "PUT",
    "PUT",
  ]);
});

it("reprend un brouillon enregistré avec ses destinataires et son contenu", async () => {
  const { view, serveur, corps, objet, etiquettes } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Plan d’été"),
  ]);
  const retenue = reponseRetenue<void>();
  serveur.retenue = retenue.promise;
  await view.findByText("Ouverture du brouillon…");
  expect(view.queryByRole("textbox", { name: "Objet" })).toBe(null);
  retenue.resolve();
  await view.findByRole("textbox", { name: "Objet" });
  expect(objet().value).toBe("Plan d’été");
  expect(etiquettes("À")).toEqual(["Zoé Müller×"]);
  expect(etiquettes("Cc")).toEqual(["bob@exemple.test×"]);
  expect(etiquettes("Cci")).toEqual([]);
  expect((await corps()).innerHTML).toBe("<p>Bonjour <b>Zoé</b></p>");
  view.getByRole("button", { name: "Supprimer le brouillon" });
  expect(serveur.demandes).toEqual([
    { methode: "GET", chemin: `/drafts/${A}` },
  ]);
  // Sans modification, fermer ne demande rien. Arrivé directement, on rejoint la
  // Réception, qui prend la place de la rédaction dans l’historique.
  const pages = window.history.length;
  fireEvent.click(view.getByRole("button", { name: "Fermer" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(window.location.pathname).toBe("/reception");
  expect(window.history.length).toBe(pages);
});

it("replie « Plus d’options » après une commande, ou par Échap depuis une option", async () => {
  const { view } = ouvrir(`/ecrire/${A}`, [brouillon(A, "Le plan")]);
  await view.findByRole("textbox", { name: "Objet" });
  const plus = view.getByRole("button", { name: "Plus d’options" });
  fireEvent.click(plus);
  const signer = await view.findByRole("checkbox", { name: "Signer" });
  // Une case se coche sans replier le menu.
  fireEvent.click(signer);
  expect(plus.getAttribute("aria-expanded")).toBe("true");
  // Échap, depuis une option, replie le menu et rend le focus à « Plus d’options ».
  fireEvent.keyDown(signer, { key: "Escape" });
  await waitFor(() => expect(plus.getAttribute("aria-expanded")).toBe("false"));
  expect(document.activeElement).toBe(plus);
  // Une commande replie le menu en ouvrant sa fenêtre.
  fireEvent.click(plus);
  fireEvent.click(
    await view.findByRole("button", { name: "Enregistrer comme modèle" }),
  );
  await waitFor(() => expect(plus.getAttribute("aria-expanded")).toBe("false"));
  await view.findByRole("dialog", { name: "Enregistrer comme modèle" });
});

it("montre Cc et Cci d’office quand l’un d’eux porte déjà une adresse", async () => {
  for (const [cc, bcc, montres] of [
    [[], [], false],
    [[bob], [], true],
    [[], [bob], true],
  ] as const) {
    const brouillonCopies = {
      ...brouillon(A, "Copies"),
      destinataires: { to: [zoe], cc: [...cc], bcc: [...bcc] },
    };
    const { view } = ouvrir(`/ecrire/${A}`, [brouillonCopies]);
    await view.findByRole("textbox", { name: "Objet" });
    expect(view.queryByLabelText("Cci") !== null, JSON.stringify(bcc)).toBe(
      montres,
    );
    expect(view.queryByRole("button", { name: "Cc/Cci" }) === null).toBe(
      montres,
    );
    view.unmount();
  }
});

it("annonce un brouillon introuvable ou indisponible", async () => {
  const { view, serveur, objet } = ouvrir(`/ecrire/${B}`, [
    brouillon(A, "Plan d’été"),
  ]);
  await view.findByText("Ce brouillon n’existe plus.");
  expect(view.queryByRole("textbox", { name: "Objet" })).toBe(null);
  // Fermer ramène à la Réception. Une panne, elle, se réessaie.
  fireEvent.click(view.getByRole("button", { name: "Fermer" }));
  await view.findByRole("heading", { name: "Réception" });
  serveur.pannes.GET = 503;
  window.history.pushState(null, "", `/ecrire/${A}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await view.findByText("Ce brouillon est indisponible.");
  expect(view.queryByText("Ce brouillon n’existe plus.")).toBe(null);
  fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
  await view.findByRole("textbox", { name: "Objet" });
  expect(objet().value).toBe("Plan d’été");
});

it("propose de conserver ou d’abandonner les modifications à la fermeture", async () => {
  const { view, serveur, objet, ecritures } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Plan d’été"),
  ]);
  await view.findByRole("textbox", { name: "Objet" });
  fireEvent.input(objet(), { target: { value: "Plan d’hiver" } });
  const fermer = async () => {
    fireEvent.click(view.getByRole("button", { name: "Fermer" }));
    return view.findByRole("dialog", { name: "Conserver vos modifications ?" });
  };
  // Continuer à écrire garde la page et la saisie.
  fireEvent.click(
    within(await fermer()).getByRole("button", { name: "Continuer à écrire" }),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBe(null));
  expect(objet().value).toBe("Plan d’hiver");
  // Conserver enregistre, puis ferme. Si l’enregistrement échoue, la page reste.
  serveur.pannes.PUT = 503;
  fireEvent.click(
    within(await fermer()).getByRole("button", { name: "Conserver" }),
  );
  await view.findByText("L’enregistrement a échoué. Réessayez.");
  expect(view.queryByRole("dialog")).toBe(null);
  expect(window.location.pathname).toBe(`/ecrire/${A}`);
  fireEvent.click(
    within(await fermer()).getByRole("button", { name: "Conserver" }),
  );
  await view.findByRole("heading", { name: "Réception" });
  expect(ecritures().map((demande) => demande.methode)).toEqual(["PUT", "PUT"]);
  expect(serveur.brouillons.get(A)?.objet).toBe("Plan d’hiver");
});

it("abandonne les modifications sans toucher au brouillon enregistré", async () => {
  const { view, serveur, objet, ecritures } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Plan d’été"),
  ]);
  await view.findByRole("textbox", { name: "Objet" });
  fireEvent.input(objet(), { target: { value: "Plan d’hiver" } });
  fireEvent.click(view.getByRole("button", { name: "Fermer" }));
  const question = await view.findByRole("dialog", {
    name: "Conserver vos modifications ?",
  });
  fireEvent.click(
    within(question).getByRole("button", {
      name: "Abandonner les modifications",
    }),
  );
  await view.findByRole("heading", { name: "Réception" });
  expect(ecritures()).toEqual([]);
  // Rouvert, le brouillon est celui du serveur : la saisie abandonnée n’y est plus.
  window.history.pushState(null, "", `/ecrire/${A}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await view.findByRole("textbox", { name: "Objet" });
  expect(objet().value).toBe("Plan d’été");
  expect(
    serveur.demandes.filter((demande) => demande.methode === "GET"),
  ).toHaveLength(2);
});

it("supprime le brouillon après confirmation", async () => {
  const { view, serveur, ecritures } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Plan d’été"),
  ]);
  const supprimer = async () => {
    fireEvent.click(
      await view.findByRole("button", { name: "Supprimer le brouillon" }),
    );
    return view.findByRole("dialog", { name: "Supprimer ce brouillon ?" });
  };
  // Annuler ne supprime rien.
  let question = await supprimer();
  within(question).getByText(
    "Il sera retiré de Pli et du dossier Brouillons de la messagerie.",
  );
  fireEvent.click(within(question).getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBe(null));
  expect(ecritures()).toEqual([]);
  expect(view.queryByRole("alert")).toBe(null);
  // Une suppression échouée laisse la rédaction ouverte.
  serveur.pannes.DELETE = 503;
  question = await supprimer();
  fireEvent.click(within(question).getByRole("button", { name: "Supprimer" }));
  await view.findByText("Le brouillon n’a pas pu être supprimé.");
  expect(view.queryByText("Brouillon supprimé")).toBeNull();
  expect(window.location.pathname).toBe(`/ecrire/${A}`);
  expect(serveur.brouillons.has(A)).toBe(true);
  question = await supprimer();
  fireEvent.click(within(question).getByRole("button", { name: "Supprimer" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(ecritures()).toEqual([
    { methode: "DELETE", chemin: `/drafts/${A}` },
    { methode: "DELETE", chemin: `/drafts/${A}` },
  ]);
  expect(serveur.brouillons.has(A)).toBe(false);
  await view.findByText("Brouillon supprimé");
});

it("liste les brouillons et reprend une seule rédaction par brouillon", async () => {
  const sans = {
    ...brouillon(B, ""),
    destinataires: { to: [], cc: [], bcc: [] },
    texte: "",
    modifie: LE_30,
  };
  const { view, serveur, objet } = ouvrir("/brouillons", [
    brouillon(A, "Plan d’été"),
    sans,
  ]);
  await view.findByRole("heading", { name: "Brouillons" });
  const liste = await view.findByRole("list", { name: "Brouillons" });
  const lignes = within(liste).getAllByRole("link");
  expect(lignes.map((ligne) => ligne.getAttribute("href"))).toEqual([
    `/ecrire/${A}`,
    `/ecrire/${B}`,
  ]);
  expect(lignes[0].textContent).toBe(
    "Zoé Müller, bob@exemple.testPlan d’étéBonjour Zoé29 nov. 2025",
  );
  expect(lignes[1].textContent).toBe("Sans destinataireSans objet30 nov. 2025");
  expect(
    within(liste)
      .getAllByRole("time")
      .map((date) => date.getAttribute("datetime")),
  ).toEqual([LE_29, LE_30].map((s) => new Date(s * 1000).toISOString()));
  // Cette messagerie n’annonce aucun dossier Brouillons.
  expect(view.queryByRole("link", { name: /dossier Brouillons/ })).toBe(null);

  // Un double-clic ne lit le brouillon qu’une fois.
  fireEvent.click(lignes[0]);
  fireEvent.click(lignes[0]);
  await view.findByRole("textbox", { name: "Objet" });
  expect(window.location.pathname).toBe(`/ecrire/${A}`);
  expect(
    serveur.demandes.filter((demande) => demande.chemin === `/drafts/${A}`),
  ).toHaveLength(1);
  // La saisie non enregistrée attend le retour sur ce brouillon.
  fireEvent.input(objet(), { target: { value: "Plan d’hiver" } });
  window.history.back();
  const retour = await view.findByRole("list", { name: "Brouillons" });
  fireEvent.click(within(retour).getAllByRole("link")[0]);
  await view.findByRole("textbox", { name: "Objet" });
  expect(objet().value).toBe("Plan d’hiver");
  expect(
    serveur.demandes.filter((demande) => demande.chemin === `/drafts/${A}`),
  ).toHaveLength(1);
  // Fermer revient à la liste d’où la rédaction a été ouverte, relue à chaque arrivée.
  fireEvent.click(view.getByRole("button", { name: "Fermer" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Abandonner les modifications" }),
  );
  await view.findByRole("list", { name: "Brouillons" });
  expect(window.location.pathname).toBe("/brouillons");
  expect(
    serveur.demandes.filter((demande) => demande.chemin === "/drafts"),
  ).toHaveLength(3);
});

it("annonce une liste vide ou indisponible et mène au dossier de la messagerie", async () => {
  const { view, serveur } = ouvrir("/brouillons");
  serveur.dossiers = [
    { id: 7, path: "Sent", role: "sent", hidden: false },
    { id: 5, path: "Drafts", role: "drafts", hidden: false },
  ];
  const retenue = reponseRetenue<void>();
  serveur.retenue = retenue.promise;
  serveur.pannes.GET = 503;
  await view.findByText("Chargement des brouillons…");
  retenue.resolve();
  await view.findByText("Les brouillons sont indisponibles.");
  fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
  await view.findByText("Aucun brouillon.");
  expect(view.queryByRole("list", { name: "Brouillons" })).toBe(null);
  const dossier = await view.findByRole("link", {
    name: "Voir le dossier Brouillons de la messagerie",
  });
  expect(dossier.getAttribute("href")).toBe("/dossier/5");
  // « Écrire » ouvre un nouveau message, d’où l’on revient à cette liste.
  fireEvent.click(view.getByRole("link", { name: "Écrire" }));
  await view.findByRole("heading", { name: "Écrire" });
  expect(window.location.pathname).toBe("/ecrire");
  fireEvent.click(view.getByRole("button", { name: "Fermer" }));
  await view.findByText("Aucun brouillon.");
  expect(window.location.pathname).toBe("/brouillons");
});

it("réduit une rédaction puis rend le focus et la sélection au champ objet", async () => {
  const { view, objet } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Plan de séance"),
  ]);
  await view.findByRole("textbox", { name: "Objet" });
  const champ = objet();
  champ.focus();
  champ.setSelectionRange(2, 7, "backward");
  fireEvent.click(view.getByRole("button", { name: "Réduire" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(view.queryByRole("textbox", { name: "Objet" })).toBeNull();
  expect(fireEvent.keyDown(window, { key: "s", ctrlKey: true })).toBe(true);
  view.getByRole("button", { name: "Menu" }).focus();
  champ.setSelectionRange(0, 0);
  fireEvent.click(
    view.getByRole("button", {
      name: "Reprendre la rédaction · Plan de séance",
    }),
  );
  await waitFor(() => expect(document.activeElement).toBe(champ));
  expect([
    champ.value,
    champ.selectionStart,
    champ.selectionEnd,
    champ.selectionDirection,
  ]).toEqual(["Plan de séance", 2, 7, "backward"]);
  expect(
    view.queryByRole("button", { name: /Reprendre la rédaction/ }),
  ).toBeNull();
});

it("rétablit le passage sélectionné dans le corps et indique la version en conflit", async () => {
  const connu = { ...brouillon(B, "Autre plan"), conflit_de: A };
  const { view, corps } = ouvrir(`/ecrire/${B}`, [connu]);
  await view.findByText("Version en conflit");
  const zone = await corps();
  Object.defineProperty(zone, "isContentEditable", {
    configurable: true,
    value: true,
  });
  zone.setAttribute("tabindex", "0");
  zone.focus();
  const selection = window.getSelection();
  const texte = zone.querySelector("p")?.firstChild;
  if (!selection || !texte) throw Error("Texte du brouillon absent");
  const plage = document.createRange();
  plage.setStart(texte, 1);
  plage.setEnd(texte, 4);
  selection.removeAllRanges();
  selection.addRange(plage);
  selection.setBaseAndExtent(texte, 4, texte, 1);
  // Le bouton peut aussi être atteint au clavier après avoir sélectionné du texte.
  view.getByRole("button", { name: "Réduire" }).focus();
  fireEvent.click(view.getByRole("button", { name: "Réduire" }));
  await view.findByRole("heading", { name: "Réception" });
  selection.removeAllRanges();
  fireEvent.click(view.getByRole("button", { name: /Reprendre la rédaction/ }));
  await waitFor(() => expect(selection.toString()).toBe("onj"));
  expect([selection.anchorOffset, selection.focusOffset]).toEqual([4, 1]);
  expect(document.activeElement).toBe(zone);
  fireEvent.click(view.getByRole("button", { name: "Fermer" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(
    view.queryByRole("button", { name: /Reprendre la rédaction/ }),
  ).toBeNull();
});

it("rend le focus au corps même si le navigateur ne fournit aucune sélection", async () => {
  const { view, corps } = ouvrir(`/ecrire/${A}`, [brouillon(A, "Note")]);
  const zone = await corps();
  Object.defineProperty(zone, "isContentEditable", {
    configurable: true,
    value: true,
  });
  zone.setAttribute("tabindex", "0");
  zone.focus();
  const lecture = vi.spyOn(window, "getSelection").mockReturnValue(null);
  try {
    fireEvent.click(view.getByRole("button", { name: "Réduire" }));
    await view.findByRole("heading", { name: "Réception" });
  } finally {
    lecture.mockRestore();
  }
  view.getByRole("button", { name: "Menu" }).focus();
  fireEvent.click(view.getByRole("button", { name: /Reprendre la rédaction/ }));
  await waitFor(() => expect(document.activeElement).toBe(zone));
});

it("replie le menu de la flèche d’Envoyer par Échap, ou quand le focus part ailleurs", async () => {
  const { view } = ouvrir(`/ecrire/${A}`, [brouillon(A, "Le plan")]);
  const fleche = await view.findByRole("button", { name: "Options d’envoi" });
  const plusTard = () =>
    view.queryByRole("button", { name: "Plus tard, à une heure programmée…" });
  fireEvent.click(fleche);
  flush();
  const commande = plusTard();
  if (!commande) throw Error("Menu d’envoi absent.");
  // Une autre touche, le focus qui passe de la flèche au menu ou quitte la page : il reste.
  fireEvent.keyDown(commande, { key: "ArrowDown" });
  fireEvent.focusOut(fleche, { relatedTarget: commande });
  fireEvent.focusOut(commande, { relatedTarget: null });
  flush();
  expect(plusTard()).toBe(commande);
  // Parti ailleurs, il se replie.
  fireEvent.focusOut(commande, { relatedTarget: document.body });
  flush();
  expect(plusTard()).toBeNull();
  // Rouvert, Échap le replie et rend le focus à la flèche.
  fireEvent.click(fleche);
  flush();
  const rouvert = plusTard();
  if (!rouvert) throw Error("Menu d’envoi absent.");
  fireEvent.keyDown(rouvert, { key: "Escape" });
  flush();
  expect(plusTard()).toBeNull();
  expect(document.activeElement).toBe(fleche);
});

it("montre la barre de mise en forme à la demande", async () => {
  const { view } = ouvrir(`/ecrire/${A}`, [brouillon(A, "Le plan")]);
  // Une lettre mise en forme propose la commande, barre cachée au départ.
  const commande = await view.findByRole("button", { name: "Mise en forme" });
  const barre = () =>
    view.container.querySelector<HTMLElement>('[role="toolbar"]');
  expect(commande.getAttribute("aria-pressed")).toBe("false");
  expect(barre()?.hidden).toBe(true);
  fireEvent.click(commande);
  flush();
  expect(commande.getAttribute("aria-pressed")).toBe("true");
  expect(barre()?.hidden).toBe(false);
  fireEvent.click(commande);
  flush();
  expect(barre()?.hidden).toBe(true);
});

it("garde ouvert Plus d’options sur une autre touche qu’Échap", async () => {
  const { view } = ouvrir(`/ecrire/${A}`, [brouillon(A, "Le plan")]);
  const bascule = await view.findByRole("button", { name: "Plus d’options" });
  const panneau = () =>
    view.container.querySelector<HTMLFieldSetElement>(
      'fieldset[aria-label="Plus d’options"]',
    );
  fireEvent.click(bascule);
  flush();
  expect(panneau()?.hidden).toBe(false);
  fireEvent.keyDown(bascule, { key: "ArrowDown" });
  flush();
  expect(panneau()?.hidden).toBe(false);
  fireEvent.keyDown(bascule, { key: "Escape" });
  flush();
  expect(panneau()?.hidden).toBe(true);
});

it("enregistre le dernier texte avant l’envoi, rend la Réception et annonce la lettre partie", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { view, ecrire, ecritures } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  await ecrire("<p>Le plan de vendredi</p>");
  // La flèche d’« Envoyer » propose aussi d’envoyer plus tard.
  fireEvent.click(view.getByRole("button", { name: "Options d’envoi" }));
  await view.findByRole("button", {
    name: "Plus tard, à une heure programmée…",
  });
  fireEvent.click(view.getByRole("button", { name: "Options d’envoi" }));
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  // Confiée au serveur, la lettre rend la page d’origine et s’annonce dans l’encart.
  await view.findByRole("heading", { name: "Réception" });
  expect(location.pathname).toBe("/reception");
  await view.findByText("Message envoyé.");
  expect(ecritures().map((d) => d.methode)).toEqual(["PUT", "POST"]);
  expect(ecritures()[0].corps).toMatchObject({ texte: "Le plan de vendredi" });
  expect(ecritures()[1]).toMatchObject({
    chemin: `/drafts/${A}/send`,
    corps: { version_attendue: 4, confirmer_sans_objet: false },
  });
  expect(view.queryByRole("button", { name: "Envoyer" })).toBeNull();
  // Quelques secondes plus tard, l’encart s’efface.
  vi.advanceTimersByTime(6000);
  await waitFor(() => expect(view.queryByText("Message envoyé.")).toBeNull());
  sessionStorage.clear();
});

it("signale depuis la Réception une lettre refusée par un destinataire et rouvre son détail", async () => {
  const { view, ecrire, serveur } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = {
    etat: "classe",
    destinataires: [
      { adresse: "bob@recette.test", code: 250, texte: "OK" },
      { adresse: "inconnu@recette.test", code: 550, texte: "Boîte inconnue" },
    ],
  };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  await view.findByRole("heading", { name: "Réception" });
  // Un refus ne passe pas pour une lettre partie : l’encart demande de la revoir.
  await view.findByText("L’envoi demande votre attention.");
  expect(view.queryByText("Message envoyé.")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Ouvrir" }));
  await view.findByText("inconnu@recette.test");
  expect(location.pathname).toBe(`/ecrire/${A}`);
  sessionStorage.clear();
});

it("pendant le délai d’annulation, Annuler l’envoi rouvre le brouillon depuis la Réception", async () => {
  const { view, ecrire, ecritures, serveur } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = {
    etat: "en_attente",
    echeance: Math.floor(Date.now() / 1000) + 10,
  };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  await view.findByRole("heading", { name: "Réception" });
  expect(view.getByRole("timer").textContent).toMatch(/^Envoi dans \d+ s$/);
  fireEvent.click(view.getByRole("button", { name: "Annuler l’envoi" }));
  // Annulé à temps, le brouillon se rouvre, de nouveau modifiable.
  await view.findByRole("button", { name: "Envoyer" });
  expect(location.pathname).toBe(`/ecrire/${A}`);
  const envoi = ecritures().find((d) => d.chemin.endsWith("/send"));
  expect(ecritures().at(-1)).toEqual({
    methode: "POST",
    chemin: `/sends/${(envoi?.corps as { operation?: string })?.operation}/cancel`,
  });
  sessionStorage.clear();
});

it("garde sous les yeux la date d’une lettre programmée, puis la suit une fois réduite", async () => {
  const { view, ecrire, serveur } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = {
    etat: "en_attente",
    echeance: Math.floor(Date.now() / 1000) + 3600,
    fuseau: "Europe/Paris",
  };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Options d’envoi" }));
  fireEvent.click(
    await view.findByRole("button", {
      name: "Plus tard, à une heure programmée…",
    }),
  );
  const fenetre = await view.findByRole("dialog", {
    name: "Programmer l’envoi",
  });
  fireEvent.click(
    within(fenetre).getByRole("button", { name: "Programmer l’envoi" }),
  );
  // Programmée, la lettre ne rend pas la page : sa date d’envoi reste affichée.
  // Le texte propre du paragraphe précède la date, écrite dans son propre élément.
  await view.findByText(/^Envoi programmé pour le$/);
  expect(location.pathname).toBe(`/ecrire/${A}`);
  // Réduite, elle s’annonce avec la même date, sans décompte en secondes.
  fireEvent.click(view.getByRole("button", { name: "Réduire" }));
  await view.findByRole("heading", { name: "Réception" });
  const suivi = document.querySelector("[data-suivi-envoi]");
  expect(suivi?.textContent).toMatch(
    /^Envoi programmé pour le .*\(Europe\/Paris\)Annuler l’envoi$/,
  );
  expect(view.queryByRole("timer")).toBeNull();
  sessionStorage.clear();
});

// Texte de l’encart qui suit l’envoi d’une rédaction réduite.
const encart = () => document.querySelector("[data-suivi-envoi]")?.textContent;

it("montre en bulle, sous la barre du haut, l’envoi d’une rédaction réduite", async () => {
  onTestFinished(() => sessionStorage.clear());
  const { view, ecrire, serveur } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = {
    etat: "en_attente",
    echeance: Math.floor(Date.now() / 1000) + 10,
  };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  await view.findByRole("heading", { name: "Réception" });
  await view.findByRole("timer");
  // L’encart rejoint la zone des bulles, juste après la barre du haut.
  const zone = document.querySelector("[data-bulles]");
  expect(zone?.previousElementSibling?.tagName).toBe("HEADER");
  expect(zone?.contains(document.querySelector("[data-suivi-envoi]"))).toBe(
    true,
  );
  // Rien n’attend d’être repris : l’aparté du bas reste masqué.
  expect(
    view.queryByRole("complementary", { name: "Reprendre la rédaction" }),
  ).toBeNull();
});

it("envoie en faisant remonter le fil sans réponse, et l’annonce dans la bulle", async () => {
  onTestFinished(() => sessionStorage.clear());
  const { view, ecrire, serveur, ecritures } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = { etat: "accepte" };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Options d’envoi" }));
  fireEvent.click(
    await view.findByRole("button", {
      name: "Maintenant, et faire remonter sans réponse…",
    }),
  );
  await view.findByRole("dialog", { name: "Faire remonter sans réponse" });
  fireEvent.click(
    view.getByRole("button", { name: "Envoyer et faire remonter" }),
  );
  await view.findByRole("heading", { name: "Réception" });
  const envoi = ecritures().find((d) => d.chemin.endsWith("/send"));
  expect(envoi?.corps).toHaveProperty("remonter_le");
  // L’encart écrit la date de remontée demandée.
  if (!envoi) throw Error("Envoi absent.");
  const quand = (envoi.corps as { remonter_le: number }).remonter_le;
  await waitFor(() =>
    expect(encart()).toBe(
      `Message envoyé.Sans réponse, il remontera le ${formateur({ dateStyle: "medium", timeStyle: "short" })().format(quand * 1000)}`,
    ),
  );
});

it("suit dans l’encart une lettre acceptée dont chaque destinataire est accepté, jusqu’à son classement", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
    sessionStorage.clear();
  });
  const { view, ecrire, serveur } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = {
    etat: "accepte",
    destinataires: [{ adresse: "bob@recette.test", code: 250, texte: "OK" }],
  };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  await view.findByRole("heading", { name: "Réception" });
  // Chaque destinataire accepté : la lettre est partie, rien n’est à revoir.
  await waitFor(() => expect(encart()).toBe("Message envoyé."));
  // Acceptée mais pas encore classée dans Envoyés, elle reste dans l’encart.
  vi.advanceTimersByTime(6000);
  await Promise.resolve();
  expect(encart()).toBe("Message envoyé.");
});

it("garde en attente dans l’encart une lettre que le serveur réessaie après un refus temporaire", async () => {
  onTestFinished(() => sessionStorage.clear());
  const { view, ecrire, serveur } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  serveur.envoi = {
    etat: "tentative",
    prochain_essai: Math.floor(Date.now() / 1000) + 60,
    destinataires: [
      { adresse: "bob@recette.test", code: 451, texte: "Réessayez plus tard" },
    ],
  };
  await ecrire("<p>Le plan de vendredi</p>");
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  await view.findByRole("heading", { name: "Réception" });
  // Le serveur réessaie : l’encart attend, sans demander de revoir la lettre.
  await waitFor(() => expect(encart()).toBe("Envoi en attente…"));
});

it("suit dans l’encart un envoi repris après un rechargement, avant de relire son reçu", async () => {
  onTestFinished(() => sessionStorage.clear());
  const operation = "op-reprise";
  sessionStorage.setItem(
    `pli.envoi.3.${A}`,
    JSON.stringify({ id: A, operation, version: 4, sansObjet: false }),
  );
  const { view, serveur } = ouvrir(`/ecrire/${A}`, [brouillon(A, "Le plan")]);
  serveur.envoi = {
    etat: "en_attente",
    echeance: Math.floor(Date.now() / 1000) + 10,
  };
  // Le reçu tarde : la rédaction reprend l’envoi en attente sans le connaître encore.
  const lecture = reponseRetenue();
  const servir = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes(`/sends/${operation}`)) await lecture.promise;
      return servir(url, init);
    }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Réduire" }));
  await view.findByRole("heading", { name: "Réception" });
  await waitFor(() => expect(encart()).toBe("Envoi en attente…"));
  // Le reçu arrivé, l’encart décompte le délai d’annulation.
  lecture.resolve(new Response());
  expect((await view.findByRole("timer")).textContent).toMatch(
    /^Envoi dans \d+ s$/,
  );
});

it("conserve une nouvelle lettre si sa création échoue au moment d’envoyer", async () => {
  const { view, saisir, ecrire, objet, serveur, ecritures } = ouvrir("/ecrire");
  await view.findByRole("textbox", { name: "Objet" });
  await saisir("À", "bob@recette.test");
  fireEvent.input(objet(), { target: { value: "Une sortie" } });
  await ecrire("<p>À demain</p>");
  serveur.pannes.PUT = 503;
  fireEvent.click(view.getByRole("button", { name: "Envoyer" }));
  await view.findByText(
    "Le brouillon doit être enregistré sur le serveur avant l’envoi.",
  );
  expect(ecritures().map((d) => d.methode)).toEqual(["PUT"]);
  expect(objet().value).toBe("Une sortie");
});

const NOA: Identite = {
  id: 3,
  nom: "Noa Martin",
  adresse: "noa@recette.test",
  signature: { texte: "Noa\nAtelier", html: "<p>Noa <b>Atelier</b></p>" },
  par_defaut: true,
};
const ATELIER: Identite = {
  id: 4,
  nom: "Atelier",
  adresse: "atelier@recette.test",
  signature: { texte: "", html: "" },
  par_defaut: false,
};
// La ligne De de la rédaction, telle qu’elle s’affiche.
const ligneDe = (view: ReturnType<typeof render>) =>
  view.getByText(
    (_, element) =>
      element?.tagName === "P" && (element.textContent ?? "").startsWith("De "),
  ).textContent;

it("signe un nouveau message de l’identité par défaut et de sa signature", async () => {
  const { view, saisir, objet, corps, ecritures } = ouvrir("/ecrire", [], {
    identites: [ATELIER, NOA],
  });
  const zone = await corps();
  expect(zone.innerHTML).toBe(
    "<p><br></p><div>-- <br><p>Noa <b>Atelier</b></p></div>",
  );
  // L’identité par défaut signe, même quand elle n’est pas la première de la liste.
  const de = view.getByRole("combobox", { name: "De" }) as HTMLSelectElement;
  expect(de.selectedOptions[0].textContent).toBe(
    "Noa Martin <noa@recette.test>",
  );
  await saisir("À", "bob@recette.test");
  fireEvent.input(objet(), { target: { value: "Signé" } });
  fireEvent.click(view.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() => expect(ecritures()).toHaveLength(1));
  expect(ecritures()[0].corps).toMatchObject({
    objet: "Signé",
    texte: "\n\n-- \nNoa\nAtelier",
    html: "<p><br></p><div>-- <br><p>Noa <b>Atelier</b></p></div>",
    identite: "noa@recette.test",
    format: "html",
  });
});

it("garde l’identité et le nom pris par un brouillon existant, sans nouvelle signature", async () => {
  const { view, corps } = ouvrir(
    `/ecrire/${A}`,
    [{ ...brouillon(A, "Le plan"), nom_identite: "Noa M." }],
    { identites: [NOA] },
  );
  expect((await corps()).innerHTML).toBe("<p>Bonjour <b>Zoé</b></p>");
  expect(ligneDe(view)).toBe("De Noa M. <noa@recette.test>");
  expect(view.queryByRole("combobox", { name: "De" })).toBeNull();
});

it("écrit en texte seul, sans corps HTML, et reprend un brouillon en texte", async () => {
  const { view, ecritures } = ouvrir("/ecrire", [], {
    identites: [NOA],
    preferences: { format: "texte", raccourci_envoi: false },
  });
  const zone = (await view.findByRole("textbox", {
    name: "Contenu du message",
  })) as HTMLTextAreaElement;
  expect(zone.tagName).toBe("TEXTAREA");
  expect(zone.value).toBe("\n\n-- \nNoa\nAtelier");
  expect(view.queryByRole("toolbar")).toBeNull();
  fireEvent.input(zone, { target: { value: "Bonjour\n\n-- \nNoa\nAtelier" } });
  fireEvent.click(view.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() => expect(ecritures()).toHaveLength(1));
  expect(ecritures()[0].corps).toMatchObject({
    texte: "Bonjour\n\n-- \nNoa\nAtelier",
    html: "",
    identite: "noa@recette.test",
    format: "texte",
  });
});

it("reprend un brouillon en texte dans une zone de texte", async () => {
  const { view } = ouvrir(`/ecrire/${A}`, [
    {
      ...brouillon(A, "En texte"),
      format: "texte",
      texte: "Bonjour",
      html: "",
    },
  ]);
  const zone = (await view.findByRole("textbox", {
    name: "Contenu du message",
  })) as HTMLTextAreaElement;
  expect([zone.tagName, zone.value]).toEqual(["TEXTAREA", "Bonjour"]);
});

it("propose les identités de la boîte quand il y en a plusieurs", async () => {
  const { view, ecritures } = ouvrir(
    `/ecrire/${A}`,
    [brouillon(A, "Le plan")],
    { identites: [NOA, ATELIER] },
  );
  const de = (await view.findByRole("combobox", {
    name: "De",
  })) as HTMLSelectElement;
  // Le brouillon garde le nom qu’il a pris, vide ici ; l’autre identité montre le sien.
  expect(
    [...de.options].map((o) => [o.value, o.textContent, o.selected]),
  ).toEqual([
    ["noa@recette.test", "noa@recette.test", true],
    ["atelier@recette.test", "Atelier <atelier@recette.test>", false],
  ]);
  fireEvent.change(de, { target: { value: "atelier@recette.test" } });
  fireEvent.click(view.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() => expect(ecritures()).toHaveLength(1));
  expect(ecritures()[0].corps).toMatchObject({
    identite: "atelier@recette.test",
  });
});

it("n’envoie pas par Ctrl ou Cmd + Entrée sans le réglage", async () => {
  const { view, ecrire, ecritures } = ouvrir(`/ecrire/${A}`, [
    brouillon(A, "Le plan"),
  ]);
  await ecrire("<p>Le plan</p>");
  await view.findByRole("button", { name: "Envoyer" });
  await new Promise((suite) => setTimeout(suite));
  expect(fireEvent.keyDown(window, { key: "Enter", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(window, { key: "Enter", metaKey: true })).toBe(true);
  await new Promise((suite) => setTimeout(suite));
  expect(ecritures().map((d) => d.methode)).toEqual([]);
});

it("envoie par Ctrl ou Cmd + Entrée quand le réglage le permet", async () => {
  // Lues après l’ouverture de la rédaction, les préférences ne font lever aucune erreur.
  const erreurs = vi.spyOn(console, "error");
  onTestFinished(() => erreurs.mockRestore());
  const { view, ecrire, ecritures } = ouvrir(
    `/ecrire/${A}`,
    [brouillon(A, "Le plan")],
    { preferences: { format: "html", raccourci_envoi: true } },
  );
  await ecrire("<p>Le plan de vendredi</p>");
  // Ni Entrée seule ni une autre touche avec Ctrl n’envoient.
  expect(fireEvent.keyDown(window, { key: "Enter" })).toBe(true);
  expect(fireEvent.keyDown(window, { key: "e", ctrlKey: true })).toBe(true);
  await waitFor(() =>
    expect(fireEvent.keyDown(window, { key: "Enter", metaKey: true })).toBe(
      false,
    ),
  );
  await view.findByText("Accepté par le serveur.");
  expect(ecritures().map((d) => d.methode)).toEqual(["PUT", "POST"]);
  expect(ecritures()[1].chemin).toBe(`/drafts/${A}/send`);
  // Une touche maintenue n’envoie pas une seconde fois.
  expect(
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true, repeat: true }),
  ).toBe(true);
  expect(erreurs).not.toHaveBeenCalled();
  sessionStorage.clear();
});
