import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import catalogue from "../../tests/dossiers.json";
import { fil, page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import type { Dossier } from "../sync";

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

const { inbox, atelier, classement, envoyes, archives, masque } =
  catalogue as Record<string, Dossier>;
const devis: Dossier = { ...atelier, id: 20, path: "Atelier/Devis" };
const boite = [inbox, atelier, classement, envoyes, archives, masque];

type Demande = [methode: string, chemin: string, corps: unknown];

// Le faux serveur rend sa liste de dossiers à chaque changement, ou la réponse imposée.
async function ouvrir(dossiers: Dossier[] = boite) {
  const serveur = {
    dossiers,
    lectures: 0,
    demandes: [] as Demande[],
    reponse: undefined as (() => Response | Promise<Response>) | undefined,
    lecture: undefined as (() => Response | Promise<Response>) | undefined,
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
      if (chemin === "/views/reception")
        return Response.json(page([fil("a", 40)]));
      if (chemin === "/folders" && methode === "GET") {
        serveur.lectures++;
        if (serveur.lecture) return serveur.lecture();
        return Response.json({ folders: serveur.dossiers });
      }
      if (chemin.startsWith("/folders")) {
        serveur.demandes.push([
          methode,
          chemin,
          JSON.parse(String(init?.body)),
        ]);
        if (serveur.reponse) return serveur.reponse();
        return Response.json({ folders: serveur.dossiers });
      }
      throw new Error(`Route inattendue ${methode} ${url}`);
    }),
  );
  window.history.replaceState(null, "", "/reception");
  const view = render(() => <App />);
  await view.findByRole("button", { name: /Lettre a/ });
  fireEvent.keyDown(window, { key: "h" });
  const menu = await view.findByRole("dialog", { name: "Menu" });
  const gerer = within(menu).getByRole("button", {
    name: "Gérer les dossiers",
  });
  const refuser = (statut: number, code: string) => {
    serveur.reponse = () =>
      Response.json({ code, message: "Refusé." }, { status: statut });
  };
  return { view, serveur, menu, gerer, refuser };
}

type Ouvert = Awaited<ReturnType<typeof ouvrir>>;

async function gestion(ouvert: Ouvert) {
  ouvert.gerer.focus();
  fireEvent.click(ouvert.gerer);
  return ouvert.view.findByRole("dialog", { name: "Gérer les dossiers" });
}

// Ferme la gestion et attend que sa boîte de dialogue ait quitté la page.
async function fermer(dialogue: HTMLElement) {
  fireEvent.click(within(dialogue).getByRole("button", { name: "Fermer" }));
  await waitFor(() => expect(dialogue.isConnected).toBe(false));
}

// Chemin de chaque dossier listé, suivi de « Masqué » pour un dossier masqué.
function geres(dialogue: HTMLElement) {
  return within(dialogue)
    .queryAllByRole("listitem")
    .map((ligne) => ligne.firstElementChild?.textContent);
}

function liens(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("link")
    .map((lien) => lien.getAttribute("aria-label"));
}

it("liste les dossiers personnels, masqués compris, et laisse les dossiers à rôle hors de portée", async () => {
  const ouvert = await ouvrir();
  // Le menu ne montre pas le dossier masqué.
  await within(ouvert.menu).findByRole("link", { name: "Atelier" });
  expect(liens(ouvert.menu)).not.toContain("Masqué");
  const dialogue = await gestion(ouvert);
  await within(dialogue).findByRole("button", { name: "Renommer Atelier" });
  expect(geres(dialogue)).toEqual(["Atelier", "Classement", "MasquéMasqué"]);
  for (const commande of [
    "Déplacer Atelier",
    "Masquer Atelier",
    "Réafficher Masqué",
  ])
    within(dialogue).getByRole("button", { name: commande });
  expect(
    within(dialogue).queryByRole("button", { name: "Masquer Masqué" }),
  ).toBeNull();
  expect(
    within(dialogue).queryByRole("button", { name: /Envoyés|Archives|INBOX/ }),
  ).toBeNull();
  expect(within(dialogue).queryByRole("alert")).toBeNull();
  expect(within(dialogue).queryByRole("status")).toBeNull();
  // « Fermer » rend le focus à la commande du menu.
  await fermer(dialogue);
  expect(
    ouvert.view.queryByRole("dialog", { name: "Gérer les dossiers" }),
  ).toBeNull();
  expect(document.activeElement).toBe(ouvert.gerer);
  expect(ouvert.serveur.demandes).toEqual([]);
});

it("crée puis renomme un sous-dossier : le menu et le sélecteur de destination suivent sans relecture", async () => {
  const ouvert = await ouvrir();
  const { view, serveur, menu } = ouvert;
  const dialogue = await gestion(ouvert);
  await within(dialogue).findByRole("button", { name: "Renommer Atelier" });
  const lectures = serveur.lectures;

  const nom = within(dialogue).getByRole<HTMLInputElement>("textbox", {
    name: "Nom du nouveau dossier",
  });
  const parent = within(dialogue).getByRole<HTMLSelectElement>("combobox", {
    name: "Ranger dans",
  });
  // Tout dossier peut en accueillir un autre. Sans choix, la racine de la boîte.
  expect(Array.from(parent.options, (option) => option.textContent)).toEqual([
    "Racine de la boîte",
    "Réception",
    "Atelier",
    "Classement",
    "Envoyés",
    "Archives",
    "Masqué",
  ]);
  expect(parent.value).toBe("");
  fireEvent.input(nom, { target: { value: "Devis" } });
  fireEvent.change(parent, { target: { value: String(atelier.id) } });
  serveur.dossiers = [...boite, devis];
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Créer le dossier" }),
  );
  await within(dialogue).findByRole("button", {
    name: "Renommer Atelier/Devis",
  });
  expect(serveur.demandes).toEqual([
    ["POST", "/folders", { nom: "Devis", parent: atelier.id }],
  ]);
  // Le formulaire est prêt pour un autre dossier.
  expect(nom.value).toBe("");
  expect(liens(menu)).toContain("Atelier/Devis");

  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Renommer Atelier/Devis" }),
  );
  const saisie = await within(dialogue).findByRole<HTMLInputElement>(
    "textbox",
    { name: "Nouveau nom de Atelier/Devis" },
  );
  // Le champ reprend le nom sans le chemin du parent, et reçoit le focus
  // sans faire défiler la liste.
  expect(saisie.value).toBe("Devis");
  expect(document.activeElement).toBe(saisie);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  expect(
    within(dialogue).queryByRole("button", { name: "Renommer Atelier/Devis" }),
  ).toBeNull();
  fireEvent.input(saisie, { target: { value: "Factures" } });
  serveur.dossiers = [...boite, { ...devis, path: "Atelier/Factures" }];
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Enregistrer" }),
  );
  const renomme = await within(dialogue).findByRole("button", {
    name: "Renommer Atelier/Factures",
  });
  expect(serveur.demandes[1]).toEqual([
    "PATCH",
    "/folders/20",
    { action: "renommer", nom: "Factures" },
  ]);
  // Le formulaire refermé, le focus revient sur la première commande de la ligne.
  expect(document.activeElement).toBe(renomme);
  expect(focus.mock.calls).toEqual([
    [{ preventScroll: true }],
    [{ preventScroll: true }],
  ]);
  focus.mockRestore();
  expect(geres(dialogue)).toEqual([
    "Atelier",
    "Classement",
    "MasquéMasqué",
    "Atelier/Factures",
  ]);
  expect(liens(menu)).toContain("Atelier/Factures");
  expect(liens(menu)).not.toContain("Atelier/Devis");

  // Le sélecteur de destination propose le dossier renommé, sans relire les dossiers.
  fireEvent.click(within(dialogue).getByRole("button", { name: "Fermer" }));
  fireEvent.keyDown(window, { key: "h" });
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  fireEvent.click(
    within(
      view.getByRole("button", { name: /Lettre a/ })
        .parentElement as HTMLElement,
    ).getByRole("checkbox"),
  );
  fireEvent.click(await view.findByRole("button", { name: "Plus" }));
  fireEvent.click(await view.findByRole("button", { name: "Déplacer" }));
  const selecteur = await view.findByRole("dialog", { name: "Déplacer 1 fil" });
  within(selecteur).getByRole("button", { name: "Atelier/Factures" });
  expect(
    within(selecteur).queryByRole("button", { name: "Masqué" }),
  ).toBeNull();
  expect(serveur.lectures).toBe(lectures);
});

it("masque un dossier, qui quitte le menu et les choix, puis le réaffiche", async () => {
  const ouvert = await ouvrir([inbox, atelier, classement]);
  const { serveur, menu } = ouvert;
  const dialogue = await gestion(ouvert);
  const masquer = await within(dialogue).findByRole("button", {
    name: "Masquer Atelier",
  });
  expect(liens(menu)).toContain("Atelier");
  serveur.dossiers = [inbox, { ...atelier, hidden: true }, classement];
  masquer.focus();
  fireEvent.click(masquer);
  const reafficher = await within(dialogue).findByRole("button", {
    name: "Réafficher Atelier",
  });
  expect(serveur.demandes).toEqual([
    ["PATCH", "/folders/2", { action: "masquer" }],
  ]);
  // La ligne reste dans la gestion, avec sa marque. La commande garde le focus.
  expect(geres(dialogue)).toEqual(["AtelierMasqué", "Classement"]);
  expect(reafficher.textContent).toBe("Réafficher");
  expect(document.activeElement).toBe(reafficher);
  expect(liens(menu)).not.toContain("Atelier");

  serveur.dossiers = [inbox, atelier, classement];
  fireEvent.click(reafficher);
  const remis = await within(dialogue).findByRole("button", {
    name: "Masquer Atelier",
  });
  expect(remis.textContent).toBe("Masquer");
  expect(serveur.demandes[1]).toEqual([
    "PATCH",
    "/folders/2",
    { action: "afficher" },
  ]);
  expect(geres(dialogue)).toEqual(["Atelier", "Classement"]);
  expect(liens(menu)).toContain("Atelier");
});

it("déplace un dossier sous un autre parent ou à la racine", async () => {
  const sousClassement = { ...devis, path: "Classement/Devis" };
  const ouvert = await ouvrir([...boite, devis]);
  const { serveur } = ouvert;
  const dialogue = await gestion(ouvert);
  fireEvent.click(
    await within(dialogue).findByRole("button", {
      name: "Déplacer Atelier/Devis",
    }),
  );
  const choix = await within(dialogue).findByRole<HTMLSelectElement>(
    "combobox",
    { name: "Déplacer Atelier/Devis dans" },
  );
  // Le parent actuel est proposé d’emblée. Le dossier lui-même ne l’est pas.
  expect(choix.value).toBe(String(atelier.id));
  expect(document.activeElement).toBe(choix);
  expect(Array.from(choix.options, (option) => option.textContent)).toEqual([
    "Racine de la boîte",
    "Réception",
    "Atelier",
    "Classement",
    "Envoyés",
    "Archives",
    "Masqué",
  ]);
  fireEvent.change(choix, { target: { value: String(classement.id) } });
  serveur.dossiers = [...boite, sousClassement];
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Enregistrer" }),
  );
  const deplace = await within(dialogue).findByRole("button", {
    name: "Déplacer Classement/Devis",
  });
  expect(serveur.demandes).toEqual([
    ["PATCH", "/folders/20", { action: "deplacer", parent: classement.id }],
  ]);

  // Sans parent choisi, le dossier rejoint la racine de la boîte.
  fireEvent.click(deplace);
  const racine = await within(dialogue).findByRole<HTMLSelectElement>(
    "combobox",
    { name: "Déplacer Classement/Devis dans" },
  );
  expect(racine.value).toBe(String(classement.id));
  fireEvent.change(racine, { target: { value: "" } });
  serveur.dossiers = [...boite, { ...devis, path: "Devis" }];
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Enregistrer" }),
  );
  await within(dialogue).findByRole("button", { name: "Déplacer Devis" });
  expect(serveur.demandes[1]).toEqual([
    "PATCH",
    "/folders/20",
    { action: "deplacer", parent: null },
  ]);

  // Un dossier de la racine ne se voit proposer aucun parent d’emblée.
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Déplacer Atelier" }),
  );
  const sansParent = await within(dialogue).findByRole<HTMLSelectElement>(
    "combobox",
    { name: "Déplacer Atelier dans" },
  );
  expect(sansParent.value).toBe("");
  expect(
    Array.from(sansParent.options, (option) => option.textContent),
  ).not.toContain("Atelier");
});

it("explique un changement refusé et garde le formulaire ouvert", async () => {
  const ouvert = await ouvrir();
  const { serveur, refuser } = ouvert;
  const dialogue = await gestion(ouvert);
  fireEvent.click(
    await within(dialogue).findByRole("button", { name: "Renommer Atelier" }),
  );
  const saisie = await within(dialogue).findByRole("textbox", {
    name: "Nouveau nom de Atelier",
  });
  const enregistrer = within(dialogue).getByRole("button", {
    name: "Enregistrer",
  });
  for (const [statut, code, message] of [
    [409, "dossier_existant", "Un dossier porte déjà ce nom à cet endroit."],
    [422, "nom_invalide", "Ce nom de dossier n’est pas utilisable."],
    [
      422,
      "parent_invalide",
      "Ce dossier ne peut pas être rangé à cet endroit.",
    ],
    [409, "dossier_refuse", "La messagerie a refusé ce changement."],
    [
      503,
      "messagerie_indisponible",
      "Le changement n’a pas été confirmé. Réessayez.",
    ],
  ] as const) {
    refuser(statut, code);
    fireEvent.click(enregistrer);
    await waitFor(() =>
      expect(within(dialogue).getByRole("alert").textContent).toBe(message),
    );
    // Le formulaire attend une autre saisie.
    expect(saisie.isConnected).toBe(true);
  }
  // « Annuler » referme le formulaire et rend le focus à la ligne.
  fireEvent.click(within(dialogue).getByRole("button", { name: "Annuler" }));
  const renommer = await within(dialogue).findByRole("button", {
    name: "Renommer Atelier",
  });
  expect(document.activeElement).toBe(renommer);
  expect(saisie.isConnected).toBe(false);

  // Une coupure s’annonce de la même façon, puis un changement confirmé efface l’alerte.
  serveur.reponse = () => Promise.reject(new Error("coupure"));
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Masquer Atelier" }),
  );
  await waitFor(() =>
    expect(within(dialogue).getByRole("alert").textContent).toBe(
      "Le changement n’a pas été confirmé. Réessayez.",
    ),
  );
  serveur.reponse = undefined;
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Masquer Atelier" }),
  );
  await waitFor(() => expect(within(dialogue).queryByRole("alert")).toBeNull());

  // Une alerte restée affichée ne survit pas à la fermeture de la gestion.
  refuser(409, "dossier_refuse");
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Masquer Classement" }),
  );
  await within(dialogue).findByRole("alert");
  await fermer(dialogue);
  const rouvert = await gestion(ouvert);
  await within(rouvert).findByRole("button", { name: "Masquer Classement" });
  expect(within(rouvert).queryByRole("alert")).toBeNull();
});

it("annonce l’attente de la messagerie, puis une création refusée garde sa saisie", async () => {
  const ouvert = await ouvrir();
  const { serveur, refuser } = ouvert;
  const dialogue = await gestion(ouvert);
  await within(dialogue).findByRole("button", { name: "Renommer Atelier" });
  const retenue = reponseRetenue<Response>();
  serveur.reponse = () => retenue.promise;
  const nom = within(dialogue).getByRole<HTMLInputElement>("textbox", {
    name: "Nom du nouveau dossier",
  });
  fireEvent.input(nom, { target: { value: "Plans" } });
  const creer = within(dialogue).getByRole("button", {
    name: "Créer le dossier",
  });
  fireEvent.click(creer);
  expect((await within(dialogue).findByRole("status")).textContent).toBe(
    "Enregistrement auprès de la messagerie…",
  );
  // Un second geste attend la réponse du premier.
  fireEvent.click(creer);
  expect(serveur.demandes).toEqual([
    ["POST", "/folders", { nom: "Plans", parent: null }],
  ]);
  retenue.resolve(Response.json({ folders: boite }));
  await waitFor(() =>
    expect(within(dialogue).queryByRole("status")).toBeNull(),
  );
  expect(nom.value).toBe("");

  refuser(409, "dossier_existant");
  fireEvent.input(nom, { target: { value: "Atelier" } });
  fireEvent.click(creer);
  await within(dialogue).findByRole("alert");
  expect(nom.value).toBe("Atelier");
});

it("dit quand la liste des dossiers se charge, manque ou ne contient aucun dossier personnel", async () => {
  const ouvert = await ouvrir([inbox, envoyes]);
  const { serveur } = ouvert;
  const retenue = reponseRetenue<Response>();
  serveur.lecture = () => retenue.promise;
  const dialogue = await gestion(ouvert);
  expect((await within(dialogue).findByRole("status")).textContent).toBe(
    "Chargement des dossiers…",
  );
  retenue.resolve(Response.json({ folders: [inbox, envoyes] }));
  await within(dialogue).findByText("Aucun dossier personnel.");
  expect(within(dialogue).queryByRole("list")).toBeNull();
  await fermer(dialogue);

  // Relecture manquée : la liste d’avant reste affichée, et la gestion propose de relire.
  serveur.lecture = () => Response.json({ folders: null });
  const perimee = await gestion(ouvert);
  const reessayer = await within(perimee).findByRole("button", {
    name: "Réessayer",
  });
  expect(reessayer.parentElement?.textContent).toBe(
    "Les dossiers sont indisponibles. Réessayer",
  );
  within(perimee).getByText("Aucun dossier personnel.");
  serveur.lecture = undefined;
  serveur.dossiers = [inbox, atelier];
  fireEvent.click(reessayer);
  await within(perimee).findByRole("button", { name: "Renommer Atelier" });
  expect(within(perimee).queryByText("Aucun dossier personnel.")).toBeNull();
  expect(
    within(perimee).queryByRole("button", { name: "Réessayer" }),
  ).toBeNull();
});

it("propose de relire une liste de dossiers jamais reçue", async () => {
  const ouvert = await ouvrir([inbox, atelier]);
  const { serveur } = ouvert;
  serveur.lecture = () => Response.json({ folders: null });
  const dialogue = await gestion(ouvert);
  const reessayer = await within(dialogue).findByRole("button", {
    name: "Réessayer",
  });
  // Sans liste, la gestion n’affirme pas qu’il n’existe aucun dossier.
  expect(within(dialogue).queryByText("Aucun dossier personnel.")).toBeNull();
  expect(within(dialogue).queryByRole("list")).toBeNull();
  expect(within(dialogue).getAllByRole("status")).toHaveLength(1);
  serveur.lecture = undefined;
  fireEvent.click(reessayer);
  await within(dialogue).findByRole("button", { name: "Renommer Atelier" });
  expect(within(dialogue).queryByRole("status")).toBeNull();
});
