import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import App from "../App";
import type { Diagnostic, Profile } from "../sync";

ouvrirLesDialogues();

const preset: Profile = {
  name: "Infomaniak",
  imap: { host: "mail.infomaniak.com", port: 993, tls: "implicit" },
  smtp: { host: "mail.infomaniak.com", port: 587, tls: "starttls" },
  domains: [],
  active: true,
  local_test: false,
  auto_provisioning: true,
  external_mailboxes: false,
};
const local: Profile = {
  ...preset,
  name: "Banc local",
  imap: { host: "127.0.0.1", port: 3993, tls: "implicit" },
  smtp: { host: "127.0.0.1", port: 3465, tls: "implicit" },
  local_test: true,
  domains: ["recette.test"],
};
const ok = {
  resolution: "ok",
  connection: "ok",
  tls: "ok",
  authentication: "ok",
} as const;
const failed: Diagnostic = {
  imap: {
    resolution: "failed",
    connection: "skipped",
    tls: "skipped",
    authentication: "skipped",
  },
  smtp: ok,
};
const token = "acces-local-fictif";

function mount() {
  window.history.replaceState(null, "", "/admin");
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  const view = render(() => <App />);
  const input = (label: string, value: string) =>
    fireEvent.input(view.getByLabelText(label), { target: { value } });
  const click = (label: string) =>
    fireEvent.click(view.getByRole("button", { name: label }));
  input("Jeton d’administration", token);
  return { fetchMock, view, click, input };
}

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

it("attend le serveur pendant l’ouverture et le diagnostic, puis permet un nouvel essai", async () => {
  const { fetchMock, view, click, input } = mount();
  let grantAccess: (response: Response) => void = () => {
    throw new Error("Demande d’accès absente");
  };
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      grantAccess = resolve;
    }),
  );
  click("Ouvrir l’administration");
  const enter = view.getByRole("button", {
    name: "Ouvrir l’administration",
  }) as HTMLButtonElement;
  await waitFor(() => expect(enter.disabled).toBe(true));
  fireEvent.submit(enter.form as HTMLFormElement);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  grantAccess(Response.json({ servers: [], presets: [preset] }));
  await view.findByText("Aucun serveur configuré.");
  click("Ajouter un serveur");
  await view.findByLabelText("Identifiant de messagerie");
  input("Identifiant de messagerie", "essai");
  input("Mot de passe de messagerie", "test");
  const test = view.getByRole("button", {
    name: "Tester",
  }) as HTMLButtonElement;
  let interrupt: (reason: Error) => void = () => {
    throw new Error("Diagnostic absent");
  };
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((_, reject) => {
      interrupt = reject;
    }),
  );
  fireEvent.submit(test.form as HTMLFormElement);
  await view.findByText("Diagnostic en cours…");
  fireEvent.submit(test.form as HTMLFormElement);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  interrupt(new Error("Connexion interrompue."));
  await view.findByText("Connexion interrompue.");
  fetchMock.mockResolvedValueOnce(Response.json({ imap: ok, smtp: ok }));
  click("Tester");
  await view.findByRole("table", { name: "Diagnostic de connexion" });
});

it("conserve l’ordre des serveurs et remplace uniquement celui qui vient d’être enregistré", async () => {
  const { fetchMock, view, click, input } = mount();
  const servers = [
    { ...local, id: 2, name: "Premier" },
    { ...local, id: 4, name: "Second" },
  ];
  fetchMock.mockResolvedValueOnce(
    Response.json({ servers, presets: [preset, local] }),
  );
  click("Ouvrir l’administration");
  await view.findByText("Premier");
  click("Modifier Premier");
  await view.findByLabelText("Identifiant de messagerie");
  input("Nom du serveur", "Modifié");
  input("Identifiant de messagerie", "essai");
  input("Mot de passe de messagerie", "test");
  fetchMock.mockResolvedValueOnce(
    Response.json({
      server: { ...servers[0], name: "Modifié" },
      diagnostic: { imap: ok, smtp: ok },
    }),
  );
  click("Tester et enregistrer");
  await view.findByText("Profil enregistré.");
  expect(
    view
      .getAllByRole("listitem")
      .map((li) => li.querySelector("strong")?.textContent),
  ).toEqual(["Modifié", "Second"]);
});

it("réserve le catalogue au jeton saisi et laisse réessayer après un refus", async () => {
  const { fetchMock, view, click } = mount();
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { code: "unauthorized", message: "Jeton refusé." },
      { status: 401 },
    ),
  );
  click("Ouvrir l’administration");
  await view.findByText("Jeton refusé.");
  expect(view.queryByText("Ajouter un serveur")).toBeNull();
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/admin/v1/servers");
  expect(init?.method).toBe("GET");
  expect(init?.credentials).toBe("omit");
  expect(new Headers(init?.headers).get("Authorization")).toBe(
    `Bearer ${token}`,
  );
  fetchMock.mockResolvedValueOnce(
    Response.json({ servers: [], presets: [preset] }),
  );
  click("Ouvrir l’administration");
  await view.findByText("Aucun serveur configuré.");
  click("Ajouter un serveur");
  await view.findByRole("button", { name: "Annuler" });
  expect(view.queryByRole("option", { name: "Banc local" })).toBeNull();
  click("Annuler");
  await view.findByText("Aucun serveur configuré.");
  click("Fermer l’administration");
  expect(
    ((await view.findByLabelText("Jeton d’administration")) as HTMLInputElement)
      .value,
  ).toBe("");
});

it("teste, crée et modifie un profil en gardant la configuration après un échec", async () => {
  const { fetchMock, view, click, input } = mount();
  fetchMock.mockResolvedValueOnce(
    Response.json({ servers: [], presets: [preset, local] }),
  );
  click("Ouvrir l’administration");
  await view.findByText("Aucun serveur configuré.");
  click("Ajouter un serveur");
  await view.findByRole("button", { name: "Annuler" });
  const smtp = within(view.getByRole("group", { name: "SMTP" }));
  expect((smtp.getByLabelText("Chiffrement") as HTMLSelectElement).value).toBe(
    "starttls",
  );
  fireEvent.change(view.getByLabelText("Préréglage"), {
    target: { value: "1" },
  });
  await view.findByText("Le certificat du banc local n’est pas vérifié.");
  input("Identifiant de messagerie", "diagnostic");
  input("Mot de passe de messagerie", "essai");
  fetchMock.mockResolvedValueOnce(Response.json(failed));
  click("Tester");
  await view.findByRole("table", { name: "Diagnostic de connexion" });
  const row = view.getByRole("row", { name: /Résolution DNS/ });
  expect(
    within(row)
      .getAllByRole("cell")
      .map((c) => c.textContent),
  ).toEqual(["Échec", "Réussi"]);
  expect(view.getAllByText("Non testé")).toHaveLength(3);
  expect(fetchMock.mock.calls[1][0]).toBe("/api/admin/v1/servers/test");
  expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
    profile: local,
    credentials: { username: "diagnostic", password: "essai" },
  });

  const server = { ...local, id: 7 };
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { server, diagnostic: { imap: ok, smtp: ok } },
      { status: 201 },
    ),
  );
  click("Tester et enregistrer");
  await view.findByText("Profil enregistré.");
  expect(fetchMock.mock.calls[2][0]).toBe("/api/admin/v1/servers");
  expect(fetchMock.mock.calls[2][1]?.method).toBe("POST");
  click("Modifier Banc local");
  await view.findByRole("heading", { name: "Modifier le serveur" });
  expect(
    (view.getByLabelText("Mot de passe de messagerie") as HTMLInputElement)
      .value,
  ).toBe("");
  input("Nom du serveur", "Nouveau");
  input("Domaines associés (séparés par des virgules)", "un.test, deux.test");
  input("Identifiant de messagerie", "essai");
  input("Mot de passe de messagerie", "refus");
  fireEvent.click(view.getByLabelText("Profil actif"));
  fetchMock.mockResolvedValueOnce(
    Response.json({ server: null, diagnostic: failed }, { status: 422 }),
  );
  click("Tester et enregistrer");
  await view.findByText("Enregistrement refusé. Vérifiez les étapes en échec.");
  const [url, init] = fetchMock.mock.calls[3];
  expect(url).toBe("/api/admin/v1/servers/7");
  expect(init?.method).toBe("PUT");
  expect(JSON.parse(String(init?.body)).profile).toMatchObject({
    name: "Nouveau",
    domains: ["un.test", "deux.test"],
    active: false,
  });
  input("Mot de passe de messagerie", "encore");
  await waitFor(() =>
    expect(view.queryByText("Diagnostic de connexion")).toBeNull(),
  );
  click("Annuler");
  await view.findByRole("button", { name: "Modifier Banc local" });
});

it("compte les profils actifs et désactive un profil après la confirmation de ses comptes", async () => {
  const { fetchMock, view, click } = mount();
  const servers = [
    { ...local, id: 2, name: "Banc" },
    { ...local, id: 4, name: "Ancien", active: false },
  ];
  fetchMock.mockResolvedValueOnce(
    Response.json({ servers, presets: [preset, local] }),
  );
  click("Ouvrir l’administration");
  await view.findByText("1 profil actif sur 2");
  expect(view.queryByRole("button", { name: "Désactiver Ancien" })).toBeNull();
  // Annuler ne change rien ; une panne s’annonce sans ouvrir la confirmation.
  fetchMock.mockResolvedValueOnce(Response.json({ comptes: [] }));
  click("Désactiver Banc");
  await view.findByText("Aucun compte n’utilise ce profil.");
  click("Annuler");
  await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { code: "panne", message: "Base indisponible." },
      { status: 503 },
    ),
  );
  click("Désactiver Banc");
  await view.findByText("Base indisponible.");
  expect(view.queryByRole("alertdialog")).toBeNull();
  fetchMock.mockResolvedValueOnce(
    Response.json({ comptes: [{ id: 1, adresse: "a…@recette.test" }] }),
  );
  click("Désactiver Banc");
  const dialogue = await view.findByRole("alertdialog", {
    name: "Désactiver « Banc » ?",
  });
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Désactiver le profil"),
  );
  expect(
    within(dialogue)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["Compte n° 1 · a…@recette.test"]);
  expect(fetchMock.mock.calls[3][0]).toBe("/api/admin/v1/servers/2/accounts");
  // Un compte arrivé entre-temps : la liste se met à jour et se confirme de nouveau.
  fetchMock.mockResolvedValueOnce(
    Response.json(
      {
        code: "comptes_modifies",
        message: "Les comptes du profil ont changé.",
        comptes: [
          { id: 1, adresse: "a…@recette.test" },
          { id: 3, adresse: "c…@recette.test" },
        ],
      },
      { status: 409 },
    ),
  );
  click("Désactiver le profil");
  await view.findByText(
    "Les comptes du profil ont changé. Vérifiez la liste avant de confirmer.",
  );
  expect(JSON.parse(String(fetchMock.mock.calls[4][1]?.body))).toEqual({
    comptes: [1],
  });
  expect(
    within(view.getByRole("alertdialog"))
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["Compte n° 1 · a…@recette.test", "Compte n° 3 · c…@recette.test"]);
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...servers[0], active: false }),
  );
  click("Désactiver le profil");
  await view.findByText("Profil « Banc » désactivé.");
  expect(fetchMock.mock.calls[5][0]).toBe("/api/admin/v1/servers/2/deactivate");
  expect(fetchMock.mock.calls[5][1]?.method).toBe("POST");
  expect(JSON.parse(String(fetchMock.mock.calls[5][1]?.body))).toEqual({
    comptes: [1, 3],
  });
  await view.findByText("0 profil actif sur 2");
  expect(view.queryByRole("alertdialog")).toBeNull();
  // Une désactivation qui échoue referme la confirmation et s’explique.
  fetchMock.mockResolvedValueOnce(Response.json({ servers, presets: [] }));
  click("Fermer l’administration");
  fireEvent.input(await view.findByLabelText("Jeton d’administration"), {
    target: { value: token },
  });
  click("Ouvrir l’administration");
  await view.findByText("1 profil actif sur 2");
  fetchMock
    .mockResolvedValueOnce(Response.json({ comptes: [] }))
    .mockResolvedValueOnce(
      Response.json(
        { code: "panne", message: "Écriture impossible." },
        { status: 503 },
      ),
    );
  click("Désactiver Banc");
  await view.findByRole("alertdialog");
  click("Désactiver le profil");
  await view.findByText("Écriture impossible.");
  expect(view.queryByRole("alertdialog")).toBeNull();
});

it("annule la désactivation par Échap et rend le focus à la commande", async () => {
  const { fetchMock, view, click } = mount();
  fetchMock.mockResolvedValueOnce(
    Response.json({
      servers: [{ ...local, id: 2, name: "Banc" }],
      presets: [],
    }),
  );
  click("Ouvrir l’administration");
  await view.findByText("1 profil actif sur 1");
  fetchMock.mockResolvedValueOnce(Response.json({ comptes: [] }));
  const commande = view.getByRole("button", { name: "Désactiver Banc" });
  commande.focus();
  const rendu = vi.spyOn(commande, "focus");
  click("Désactiver Banc");
  const dialogue = await view.findByRole("alertdialog", {
    name: "Désactiver « Banc » ?",
  });
  expect(dialogue.tagName).toBe("DIALOG");
  fireEvent(dialogue, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
  expect(document.activeElement).toBe(commande);
  // Le focus revient sans faire défiler la page jusqu’à la commande.
  expect(rendu).toHaveBeenLastCalledWith({ preventScroll: true });
  expect(
    fetchMock.mock.calls.some(([url]) => String(url).endsWith("/deactivate")),
  ).toBe(false);
});

function exploitation(maintenant: number) {
  return {
    comptes: [
      {
        id: 3,
        profil: 1,
        adresse: "a…@recette.test",
        synchro: {
          derniere_reussite: maintenant - 4,
          erreur: { classe: "injoignable", depuis: maintenant - 90 },
          dossiers: [
            { id: 7, role: "inbox", verifie_le: maintenant - 4 },
            { id: 8, role: null, verifie_le: null },
          ],
        },
        actions_en_attente: 2,
        depots_en_attente: 1,
        envois_en_file: 0,
        indexation: { entetes_a_importer: 5, textes_non_indexes: 12 },
        erreurs_smtp: { destinataire: 2 },
        espace: { corps: 2048, fichiers: 0 },
        index: null as unknown,
      },
    ],
    espace: { base: 3 * 1024 * 1024, wal: 512 },
  };
}

it("montre l’exploitation des comptes, relance un dossier et reconstruit un index", async () => {
  const { fetchMock, view, click } = mount();
  const maintenant = 1_800_000_000;
  const horloge = vi.spyOn(Date, "now").mockReturnValue(maintenant * 1000);
  onTestFinished(() => horloge.mockRestore());
  let etat = exploitation(maintenant);
  const actions: string[] = [];
  fetchMock.mockImplementation(async (url, init) => {
    const chemin = String(url);
    if (chemin === "/api/admin/v1/servers")
      return Response.json({ servers: [], presets: [preset] });
    if (chemin === "/api/admin/v1/accounts") return Response.json(etat);
    actions.push(`${init?.method} ${chemin}`);
    if (chemin.endsWith("/folders/8/resync"))
      return Response.json(
        {
          code: "dossier_introuvable",
          message: "Ce dossier n’appartient pas à ce compte.",
        },
        { status: 404 },
      );
    return new Response(null, { status: 202 });
  });
  click("Ouvrir l’administration");
  await view.findByText("Aucun serveur configuré.");
  click("Exploitation");
  const compte = await view.findByRole("article", {
    name: "Compte n° 3 · a…@recette.test",
  });
  const mesures = Object.fromEntries(
    within(compte)
      .getAllByRole("term")
      .map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
  );
  expect(mesures).toEqual({
    "Dernière synchronisation réussie": "il y a 4 s",
    Panne: "messagerie injoignable, il y a 1 min",
    "Actions en attente": "2",
    "Brouillons à déposer": "1",
    "Envois en file": "0",
    "En-têtes à importer": "5",
    "Textes non indexés": "12",
    "Refus SMTP": "destinataire : 2",
    Espace: "corps 2 Kio, fichiers 0 o",
    "Index de recherche": "aucune reconstruction depuis le démarrage",
  });
  expect(view.getByText("Base 3 Mio · journal d’écriture 512 o")).toBeTruthy();
  const dossiers = within(
    view.getByRole("table", { name: "Dossiers du compte n° 3" }),
  );
  expect(
    dossiers.getAllByRole("row").map((r) =>
      within(r)
        .queryAllByRole("rowheader")
        .concat(within(r).queryAllByRole("cell"))
        .map((c) => c.textContent),
    ),
  ).toEqual([
    [],
    ["Réception", "il y a 4 s", "Relancer"],
    ["Dossier n° 8", "jamais depuis le démarrage", "Relancer"],
  ]);
  etat = {
    ...etat,
    comptes: [
      {
        ...etat.comptes[0],
        synchro: { ...etat.comptes[0].synchro, erreur: null as never },
      },
    ],
  };
  click("Relancer Réception du compte n° 3");
  await view.findByText("Vérification de Réception relancée.");
  // Relu après la relance, le compte garde son bloc et perd sa panne.
  await within(compte).findByText("aucune");
  click("Relancer Dossier n° 8 du compte n° 3");
  expect((await view.findByRole("alert")).textContent).toBe(
    "Ce dossier n’appartient pas à ce compte.",
  );
  etat = {
    ...etat,
    comptes: [
      {
        ...etat.comptes[0],
        index: { etat: "en_cours", faites: 100, total: 300 },
      },
    ],
  };
  click("Reconstruire l’index de recherche");
  await view.findByText("reconstruction en cours (100 sur 300)");
  await view.findByText("Reconstruction de l’index du compte n° 3 lancée.");
  expect(
    (
      view.getByRole("button", {
        name: "Reconstruire l’index de recherche",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(actions).toEqual([
    "POST /api/admin/v1/accounts/3/folders/7/resync",
    "POST /api/admin/v1/accounts/3/folders/8/resync",
    "POST /api/admin/v1/accounts/3/search-index/rebuild",
  ]);
});

it("affiche le journal du serveur et sa panne", async () => {
  const { fetchMock, view, click } = mount();
  let journal: Response = Response.json({ lignes: [] });
  fetchMock.mockImplementation(async (url) =>
    String(url) === "/api/admin/v1/logs"
      ? journal
      : Response.json({ servers: [], presets: [preset] }),
  );
  click("Ouvrir l’administration");
  await view.findByText("Aucun serveur configuré.");
  click("Journal");
  await view.findByText("Le journal est vide.");
  expect(
    view.getByRole("button", { name: "Journal" }).getAttribute("aria-pressed"),
  ).toBe("true");
  journal = Response.json({
    lignes: ["INFO Serveur prêt", "WARN Synchronisation du compte à reprendre"],
  });
  click("Actualiser");
  expect(
    (await view.findByRole("log", { name: "Journal du serveur" })).textContent,
  ).toBe("INFO Serveur prêt\nWARN Synchronisation du compte à reprendre");
  journal = Response.json(
    { code: "panne", message: "Journal illisible." },
    { status: 503 },
  );
  click("Actualiser");
  expect((await view.findByRole("alert")).textContent).toBe(
    "Journal illisible.",
  );
  click("Serveurs");
  await view.findByText("Aucun serveur configuré.");
});

it("règle l’instance et dit, pour chaque réglage, si une boîte peut le changer", async () => {
  const { fetchMock, view, click, input } = mount();
  const instance = {
    theme: { valeur: "clair", modifiable: true },
    langue: { valeur: "fr", modifiable: true },
    format_horaire: { valeur: "24h", modifiable: true },
    largeur_lecture: { valeur: "normale", modifiable: true },
    densite: { valeur: "confortable", modifiable: true },
    lignes_par_page: { valeur: null, modifiable: true },
  };
  let lecture = Response.json(instance);
  let refus: Response | undefined;
  fetchMock.mockImplementation(async (url, init) => {
    if (String(url) !== "/api/admin/v1/preferences")
      return Response.json({ servers: [], presets: [preset] });
    if (init?.method !== "PUT") return lecture;
    return refus ?? Response.json(JSON.parse(String(init.body)));
  });
  click("Ouvrir l’administration");
  await view.findByText("Aucun serveur configuré.");
  lecture = Response.json(
    { code: "panne", message: "Réglages illisibles." },
    { status: 503 },
  );
  click("Réglages");
  expect((await view.findByRole("alert")).textContent).toBe(
    "Réglages illisibles.",
  );
  click("Serveurs");
  await view.findByText("Aucun serveur configuré.");
  lecture = Response.json(instance);
  click("Réglages");
  const theme = (await view.findByLabelText("Thème")) as HTMLSelectElement;
  expect(theme.value).toBe("clair");
  const libre = (libelle: string) =>
    within(
      view.getByLabelText(libelle).closest("fieldset") as HTMLElement,
    ).getByLabelText("Modifiable par chaque compte") as HTMLInputElement;
  expect(libre("Thème").checked).toBe(true);
  expect((view.getByLabelText("Fils par page") as HTMLInputElement).value).toBe(
    "",
  );
  // Le thème sombre s’impose à toutes les boîtes ; la taille de page reste libre.
  fireEvent.change(theme, { target: { value: "sombre" } });
  fireEvent.click(libre("Thème"));
  input("Fils par page", "12");
  // Les choix s’appliquent avant l’enregistrement, comme entre deux gestes.
  flush();
  click("Enregistrer les réglages");
  await view.findByText("Réglages de l’instance enregistrés.");
  const [url, demande] = fetchMock.mock.calls.at(-1) ?? [];
  expect(url).toBe("/api/admin/v1/preferences");
  expect(demande?.method).toBe("PUT");
  expect(new Headers(demande?.headers).get("Authorization")).toBe(
    `Bearer ${token}`,
  );
  expect(JSON.parse(String(demande?.body))).toEqual({
    ...instance,
    theme: { valeur: "sombre", modifiable: false },
    lignes_par_page: { valeur: 12, modifiable: true },
  });
  expect(libre("Thème").checked).toBe(false);
  // Vider la taille rend la page du serveur ; un refus s’annonce sans rien perdre.
  input("Fils par page", "");
  await waitFor(() =>
    expect(view.queryByText("Réglages de l’instance enregistrés.")).toBe(null),
  );
  refus = Response.json(
    { code: "reglage_invalide", message: "Réglage invalide." },
    { status: 422 },
  );
  click("Enregistrer les réglages");
  expect((await view.findByRole("alert")).textContent).toBe(
    "Réglage invalide.",
  );
  expect(
    JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)).lignes_par_page,
  ).toEqual({ valeur: null, modifiable: true });
  expect((view.getByLabelText("Thème") as HTMLSelectElement).value).toBe(
    "sombre",
  );
  // Une taille nulle saisie reste affichée telle quelle, que le serveur la refuse ou non.
  input("Fils par page", "0");
  flush();
  expect((view.getByLabelText("Fils par page") as HTMLInputElement).value).toBe(
    "0",
  );
});
