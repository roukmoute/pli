import { createRouter } from "@solidjs/router";
import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../i18n";
import { ApiError } from "../sync/api";
import * as cache from "../sync/cache";
import * as onglet from "../sync/onglet";
import * as api from "../sync/session";
import Boites from "./Boites";
import { labels } from "./language";

vi.mock("../sync/session", () => ({
  lireComptes: vi.fn(),
  ajouterBoite: vi.fn(),
  verifierBoite: vi.fn(),
  choisirBoite: vi.fn(),
  retirerBoite: vi.fn(),
}));
vi.mock("../sync/onglet", () => ({
  allerDansBoite: vi.fn(),
  annoncerRetrait: vi.fn(),
  effacerPosition: vi.fn(),
  confirmerBoite: vi.fn(),
  choisirReception: vi.fn(),
  memoriserPage: vi.fn(),
}));
vi.mock("../sync/cache", () => ({
  basculerAppareil: vi.fn(),
  oublierBoite: vi.fn(),
}));

const alice = "alice@recette.test",
  bob = "bob@recette.test";
const session = { account_id: 2, address: bob, expires_at: 2222222222 };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.lireComptes).mockResolvedValue({
    boites: [
      { id: 1, adresse: alice },
      { id: 2, adresse: bob },
    ],
    gestion: true,
  });
  vi.mocked(api.choisirBoite).mockResolvedValue(session);
  vi.mocked(api.ajouterBoite).mockResolvedValue(session);
  vi.mocked(api.verifierBoite).mockResolvedValue({ adresse: bob });
  vi.mocked(api.retirerBoite).mockResolvedValue(session);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function ouvrir(
  sauve = vi
    .fn<() => Promise<string | undefined>>()
    .mockResolvedValue(undefined),
  toutes = false,
  etat: object | null = { retour: "/reception" },
  chemin = "/compte",
  compte = 1,
) {
  const fermer = vi.fn();
  // La page « Comptes et réglages » vit dans le routeur, ouverte depuis la Réception.
  history.replaceState(etat, "", chemin);
  const Page = () => (
    <Boites
      compte={compte}
      toutes={toutes}
      adresse={compte === 1 ? alice : bob}
      textes={labels.fr}
      fermer={fermer}
      echec={false}
      conserver={sauve}
      aEnregistrer={() => false}
      enregistrer={vi.fn()}
    />
  );
  const Routeur = createRouter({
    routes: [
      { path: "/compte", component: Page },
      { path: "/compte/ajouter", component: Page },
      { path: "/reception", component: () => <h1>Réception</h1> },
    ],
  });
  const vue = render(() => <Routeur>{(route) => route.children}</Routeur>);
  if (chemin === "/compte")
    await vue.findByRole("heading", { name: "Comptes et réglages", level: 1 });
  await waitFor(() => expect(api.lireComptes).toHaveBeenCalled());
  return { ...vue, sauve, fermer };
}

it("présente les identités de chaque boîte et sépare la déconnexion des rubriques", async () => {
  const lou = "lou.noel@recette.test";
  vi.mocked(api.lireComptes).mockResolvedValueOnce({
    boites: [
      { id: 1, adresse: alice, nom: "Alice Martin", couleur: 3 },
      { id: 2, adresse: lou, nom: "", couleur: 0 },
    ],
    gestion: true,
  });
  const vue = await ouvrir(undefined, true);
  const boites = vue.getByRole("region", { name: "Boîtes" });
  const toutes = within(boites).getByRole("button", {
    name: "Toutes les boîtes",
    current: true,
  });
  const personne = within(boites).getByRole("button", {
    name: alice,
    description: "Alice Martin",
  });
  const autre = within(boites).getByRole("button", {
    name: lou,
    description: "lou noel",
  });
  expect(personne.querySelector('[data-couleur="3"]')?.textContent).toBe("AM");
  expect(autre.querySelector('[data-couleur="0"]')?.textContent).toBe("LN");
  // Seul le nom déduit de l’adresse reçoit les majuscules automatiques.
  expect(personne.querySelector("strong")?.hasAttribute("data-defaut")).toBe(
    false,
  );
  expect(autre.querySelector("strong")?.hasAttribute("data-defaut")).toBe(true);
  const repere = (ligne: HTMLElement) =>
    ligne.lastElementChild?.querySelector("path")?.getAttribute("d");
  expect(repere(toutes)).toBeTruthy();
  expect(repere(toutes)).not.toBe(repere(personne));
  expect(repere(autre)).toBe(repere(personne));
  const rubriques = vue.getByRole("navigation", { name: "Rubriques" });
  const sortie = vue.getByRole("button", { name: labels.fr.close });
  expect(boites.nextElementSibling).toBe(rubriques);
  expect(rubriques.nextElementSibling?.contains(sortie)).toBe(true);
  expect(api.lireComptes).toHaveBeenCalledTimes(1);
});

it("bascule une seule fois, conserve les dernières frappes avant de rejoindre la seconde boîte", async () => {
  let finir!: (v: api.Session) => void;
  vi.mocked(api.choisirBoite).mockReturnValue(
    new Promise((resolve) => {
      finir = resolve;
    }),
  );
  const vue = await ouvrir();
  expect(
    vue.getByRole("button", { name: alice }).hasAttribute("disabled"),
  ).toBe(true);
  const autre = vue.getByRole("button", { name: bob });
  expect(
    vue.getByRole("button", { name: alice }).getAttribute("aria-current"),
  ).toBe("true");
  expect(autre.hasAttribute("aria-current")).toBe(false);
  fireEvent.click(autre);
  fireEvent.click(autre);
  await waitFor(() => expect(api.choisirBoite).toHaveBeenCalledTimes(1));
  expect(autre.hasAttribute("disabled")).toBe(true);
  expect(
    vue
      .getByRole("button", { name: "Retirer cette boîte" })
      .hasAttribute("disabled"),
  ).toBe(true);
  finir(session);
  await waitFor(() =>
    expect(onglet.allerDansBoite).toHaveBeenCalledWith(2, undefined),
  );
  expect(vue.sauve).toHaveBeenCalledTimes(2);
  // Ouverte sans page d’origine connue, la page de compte retient la page affichée.
  expect(onglet.memoriserPage).toHaveBeenCalledWith(1, undefined);
  expect(cache.basculerAppareil).toHaveBeenCalledWith(session);
  expect(cache.oublierBoite).not.toHaveBeenCalled();
});

it("garde la boîte de départ et la saisie quand une sauvegarde échoue avant ou pendant le basculement", async () => {
  const vue = await ouvrir();
  const autre = vue.getByRole("button", { name: bob });
  vue.sauve.mockResolvedValueOnce("Transfert en cours.");
  fireEvent.click(autre);
  await vue.findByText("Transfert en cours.");
  expect(api.choisirBoite).not.toHaveBeenCalled();
  vue.sauve
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("Saisie en attente.");
  fireEvent.click(autre);
  await vue.findByText("Saisie en attente.");
  expect(onglet.allerDansBoite).not.toHaveBeenCalled();
});

const ajout = "/compte/ajouter";
const identifiants = async () => {
  vi.mocked(api.lireComptes).mockResolvedValue({
    boites: [{ id: 1, adresse: alice, libelle: "Perso", couleur: 0 }],
    gestion: true,
  });
  const vue = await ouvrir();
  fireEvent.click(
    await vue.findByRole("button", { name: "Ajouter une boîte" }),
  );
  const commencer = await vue.findByRole("button", { name: t("linkStart") });
  expect(location.pathname).toBe(ajout);
  expect(vue.getByText("Perso").closest("small")?.dataset.couleur).toBe("0");
  expect(vue.container.querySelectorAll("dt")).toHaveLength(6);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  vue.getByRole("main").scrollTop = 850;
  fireEvent.click(commencer);
  const adresse = await vue.findByLabelText("Adresse de messagerie");
  expect(vue.getByRole("main").scrollTop).toBe(0);
  expect(document.activeElement).toBe(
    vue.getByRole("heading", { name: t("linkStart") }),
  );
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  focus.mockRestore();
  fireEvent.input(adresse, { target: { value: "bob@RECETTE.test" } });
  fireEvent.input(vue.getByLabelText("Secret de messagerie"), {
    target: { value: "recette" },
  });
  const form = vue
    .getByRole("button", { name: t("linkVerify") })
    .closest("form") as HTMLFormElement;
  return { ...vue, form };
};

it("vérifie sans rattacher, puis attend une confirmation explicite sur l’adresse vérifiée", async () => {
  const vue = await identifiants();
  let finir!: (b: { adresse: string }) => void;
  vi.mocked(api.verifierBoite).mockReturnValueOnce(
    new Promise((resolve) => {
      finir = resolve;
    }),
  );
  fireEvent.submit(vue.form);
  fireEvent.submit(vue.form);
  expect(api.verifierBoite).toHaveBeenCalledTimes(1);
  expect(api.verifierBoite).toHaveBeenCalledWith(
    "bob@RECETTE.test",
    "recette",
    expect.any(AbortSignal),
  );
  expect(
    (await vue.findByRole("button", { name: t("linkChecking") })).hasAttribute(
      "disabled",
    ),
  ).toBe(true);
  finir({ adresse: bob });
  const confirmer = await vue.findByRole("button", {
    name: t("attachMailbox"),
  });
  expect(vue.getByText(bob)).toBeTruthy();
  expect(vue.getByText(alice)).toBeTruthy();
  expect(vue.getByText("bob")).toBeTruthy();
  expect(api.ajouterBoite).not.toHaveBeenCalled();
  expect(vue.container.querySelector("input")).toBeNull();
  const replace = vi.fn();
  vi.stubGlobal("location", { replace });
  fireEvent.click(confirmer);
  fireEvent.click(confirmer);
  await waitFor(() =>
    expect(replace).toHaveBeenCalledWith("/compte/ajouter?boite=2&liee"),
  );
  expect(onglet.choisirReception).toHaveBeenCalledWith("toutes");
  expect(api.ajouterBoite).toHaveBeenCalledTimes(1);
  expect(api.ajouterBoite).toHaveBeenCalledWith(bob, "recette");
  expect(cache.basculerAppareil).toHaveBeenCalledWith(session);
});
it("permet de corriger les identifiants après un refus, une coupure ou une adresse déjà liée", async () => {
  const vue = await identifiants();
  vi.mocked(api.verifierBoite)
    .mockRejectedValueOnce(
      new ApiError(
        422,
        "identifiants_invalides",
        "Adresse ou secret incorrect.",
      ),
    )
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ adresse: alice });
  for (const erreur of [
    "Adresse ou secret incorrect.",
    t("connectionInterrupted"),
    t("linkDuplicate"),
  ]) {
    fireEvent.submit(vue.form);
    await vue.findByText(erreur);
    expect(api.ajouterBoite).not.toHaveBeenCalled();
    expect(vue.form.isConnected).toBe(true);
    expect(
      vue
        .getByRole("button", { name: t("linkVerify") })
        .hasAttribute("disabled"),
    ).toBe(false);
  }
  fireEvent.submit(vue.form);
  vi.mocked(api.ajouterBoite).mockRejectedValueOnce(
    new ApiError(403, "refus", "Accès refusé."),
  );
  fireEvent.click(await vue.findByRole("button", { name: t("attachMailbox") }));
  await vue.findByText("Accès refusé.");
  fireEvent.click(vue.getByRole("button", { name: t("linkChange") }));
  expect(
    (await vue.findByLabelText<HTMLInputElement>("Secret de messagerie")).value,
  ).toBe("");
  expect(
    vue.getByLabelText<HTMLInputElement>("Adresse de messagerie").value,
  ).toBe(bob);
  expect(vue.queryByRole("alert")).toBeNull();
});
it("annule une vérification encore en cours en revenant aux réglages", async () => {
  const vue = await identifiants();
  let finir!: (b: { adresse: string }) => void;
  vi.mocked(api.verifierBoite).mockReturnValueOnce(
    new Promise((resolve) => {
      finir = resolve;
    }),
  );
  fireEvent.submit(vue.form);
  fireEvent.click(vue.getByRole("button", { name: t("accountTitle") }));
  await vue.findByRole("button", { name: t("addMailbox") });
  expect(vi.mocked(api.verifierBoite).mock.calls[0][2].aborted).toBe(true);
  finir({ adresse: bob });
  expect(api.ajouterBoite).not.toHaveBeenCalled();
});
it("permet de revenir aux réglages après vérification sans ajouter la boîte", async () => {
  const vue = await identifiants();
  fireEvent.submit(vue.form);
  await vue.findByRole("button", { name: t("attachMailbox") });
  const avant = history.length;
  fireEvent.click(vue.getByRole("button", { name: t("accountTitle") }));
  await vue.findByRole("button", { name: t("addMailbox") });
  expect(history.length).toBe(avant);
  expect(api.ajouterBoite).not.toHaveBeenCalled();
});
it("reprend après une saisie tardive sans doubler le rattachement", async () => {
  const vue = await identifiants();
  vue.sauve
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("Saisie en attente.");
  fireEvent.submit(vue.form);
  fireEvent.click(await vue.findByRole("button", { name: t("attachMailbox") }));
  await vue.findByText("Saisie en attente.");
  expect(vue.queryByRole("button", { name: t("linkChange") })).toBeNull();
  const replace = vi.fn();
  vi.stubGlobal("location", { replace });
  fireEvent.click(vue.getByRole("button", { name: t("retry") }));
  await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
  expect(api.ajouterBoite).toHaveBeenCalledTimes(1);
});
it("explique la connexion principale puis montre les vraies étiquettes avant la Réception unifiée", async () => {
  vi.mocked(api.lireComptes).mockResolvedValue({
    gestion: true,
    boites: [
      { id: 1, adresse: alice, libelle: "Perso", couleur: 3 },
      { id: 2, adresse: bob, libelle: "Pro", couleur: 2 },
    ],
  });
  const vue = await ouvrir(undefined, false, null, `${ajout}?boite=2&liee`, 2);
  await vue.findByRole("heading", { name: t("linkDone") });
  expect(vue.container.querySelector("mark")?.textContent).toBe(alice);
  expect(vue.getByText(bob)).toBeTruthy();
  fireEvent.click(vue.getByRole("button", { name: t("linkNext") }));
  await vue.findByRole("heading", { name: t("linkSwitch") });
  expect(vue.getByText("Pro").closest("small")?.dataset.couleur).toBe("2");
  expect(vue.getByText("Perso").closest("small")?.dataset.couleur).toBe("3");
  expect(
    vue
      .getByText(t("allMailboxes"), { selector: "bdi" })
      .closest("[aria-current]")
      ?.getAttribute("aria-current"),
  ).toBe("true");
  const avant = history.length;
  fireEvent.click(vue.getByRole("button", { name: t("linkInbox") }));
  await vue.findByRole("heading", { name: "Réception" });
  expect(history.length).toBe(avant);
});
it("vérifie la gestion, recharge la liste après erreur et ignore une confirmation sans nouvelle boîte", async () => {
  vi.mocked(api.lireComptes)
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({
      gestion: false,
      boites: [{ id: 2, adresse: bob }],
    });
  const vue = await ouvrir(undefined, false, null, ajout);
  await vue.findByText(t("mailboxesUnavailable"));
  fireEvent.click(vue.getByRole("button", { name: t("retry") }));
  await vue.findByText(t("linkDenied"));
  expect(vue.queryByRole("button", { name: t("linkStart") })).toBeNull();
  vue.unmount();
  const autre = await ouvrir(undefined, false, null, `${ajout}?liee`);
  await autre.findByRole("heading", { name: t("linkTitle") });
});
it("rattache une troisième boîte à l’adresse principale depuis la seconde", async () => {
  const vue = await ouvrir(undefined, false, null, ajout, 2);
  await vue.findByRole("heading", { name: t("linkTitle") });
  expect(vue.container.querySelector("dd strong")?.textContent).toBe(alice);
  fireEvent.click(vue.getByRole("button", { name: t("linkStart") }));
  await vue.findByText(bob);
});

it("réserve les invitations à l’administrateur et protège sa dernière boîte", async () => {
  const premiere = { id: 1, adresse: alice };
  const seconde = { id: 2, adresse: bob };
  const inviter = { name: "Inviter une personne" };
  const retirer = { name: "Retirer cette boîte" };
  vi.mocked(api.lireComptes).mockResolvedValueOnce({
    boites: [premiere],
    gestion: true,
    administrateur: true,
  });
  const admin = await ouvrir();
  await admin.findByRole("button", inviter);
  expect(admin.queryByRole("button", retirer)).toBeNull();
  admin.unmount();
  vi.mocked(api.lireComptes).mockResolvedValueOnce({
    boites: [premiere, seconde],
    gestion: true,
    administrateur: true,
  });
  const plusieurs = await ouvrir();
  await plusieurs.findByRole("button", inviter);
  expect(plusieurs.getByRole("button", retirer)).toBeTruthy();
  plusieurs.unmount();
  vi.mocked(api.lireComptes).mockResolvedValueOnce({
    boites: [premiere],
    gestion: true,
  });
  const invite = await ouvrir();
  await invite.findByRole("button", retirer);
  expect(invite.queryByRole("button", inviter)).toBeNull();
});

it("explique les effets du retrait, permet de l’annuler et purge la seule boîte confirmée", async () => {
  const vue = await ouvrir();
  const retirer = async () =>
    fireEvent.click(
      await vue.findByRole("button", { name: "Retirer cette boîte" }),
    );
  await retirer();
  await vue.findByText(/chez votre hébergeur/);
  fireEvent.click(vue.getByRole("button", { name: "Annuler" }));
  expect(api.retirerBoite).not.toHaveBeenCalled();
  await retirer();
  fireEvent.click(await vue.findByRole("button", { name: "Retirer de Pli" }));
  await waitFor(() =>
    expect(onglet.allerDansBoite).toHaveBeenCalledWith(2, undefined),
  );
  expect(api.retirerBoite).toHaveBeenCalledWith(1);
  expect(cache.oublierBoite).toHaveBeenCalledWith(1);
  expect(onglet.annoncerRetrait).toHaveBeenCalledWith(1);
  expect(onglet.effacerPosition).toHaveBeenCalledWith(1);
  expect(vue.sauve).toHaveBeenCalledTimes(1);
});

it("une session secondaire affiche ses seules actions et une panne laisse disponible la déconnexion", async () => {
  vi.mocked(api.lireComptes).mockResolvedValue({
    boites: [{ id: 1, adresse: alice }],
    gestion: false,
  });
  const vue = await ouvrir();
  expect(vue.queryByText("Ajouter une boîte")).toBeNull();
  expect(vue.queryByRole("button", { name: "Toutes les boîtes" })).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: labels.fr.close }));
  expect(vue.fermer).toHaveBeenCalled();
  vue.unmount();
  vi.mocked(api.lireComptes).mockRejectedValue(new Error("hors ligne"));
  const panne = await ouvrir();
  await panne.findByText("La liste des boîtes est indisponible.");
  panne.getByRole("button", { name: labels.fr.close });
});

it.each([
  ["screenHistory", "/historique-du-tri"],
  ["rules", "/regles"],
  ["absenceTitle", "/absence"],
  ["settings", "/reglages"],
  ["recycling", "/recyclage"],
] as const)("mène à la rubrique %s, avec son icône", async (cle, adresse) => {
  const vue = await ouvrir();
  const rubriques = vue.getByRole("navigation", { name: "Rubriques" });
  expect(within(rubriques).getAllByRole("link")).toHaveLength(5);
  const lien = within(rubriques).getByRole("link", { name: t(cle) });
  expect(lien.getAttribute("href")).toBe(adresse);
  expect(lien.querySelector("svg")).not.toBeNull();
});

it("ouverte sans page d’origine, change de boîte sans erreur", async () => {
  const vue = await ouvrir(undefined, false, null);
  fireEvent.click(vue.getByRole("button", { name: bob }));
  await waitFor(() =>
    expect(onglet.allerDansBoite).toHaveBeenCalledWith(2, undefined),
  );
  expect(onglet.memoriserPage).toHaveBeenCalledWith(1, undefined);
});

it("ouvre directement la réception filtrée de chaque adresse depuis Toutes les boîtes", async () => {
  const vue = await ouvrir(undefined, true);
  expect(
    vue
      .getByRole("button", { name: "Toutes les boîtes" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    vue.getByRole("button", { name: alice }).hasAttribute("aria-current"),
  ).toBe(false);
  expect(vue.getByRole("button", { name: `Retirer ${alice}` })).toBeDefined();
  fireEvent.click(vue.getByRole("button", { name: bob }));
  await waitFor(() =>
    expect(onglet.allerDansBoite).toHaveBeenCalledWith(2, "filtre"),
  );
});

it("rejoint la réception commune depuis une seule boîte", async () => {
  const vue = await ouvrir();
  vi.mocked(api.choisirBoite).mockResolvedValue({
    ...session,
    account_id: 1,
    address: alice,
  });
  fireEvent.click(vue.getByRole("button", { name: "Toutes les boîtes" }));
  await waitFor(() =>
    expect(onglet.allerDansBoite).toHaveBeenCalledWith(1, "toutes"),
  );
});

it("signale dans la liste la boîte dont le secret est refusé", async () => {
  vi.mocked(api.lireComptes).mockResolvedValue({
    boites: [
      { id: 1, adresse: alice },
      { id: 2, adresse: bob, a_reconnecter: true },
    ],
    gestion: true,
  });
  const { findByRole, getByRole } = await ouvrir();
  const boiteBob = await findByRole("button", {
    name: `${bob} ${t("reconnectBadge")}`,
  });
  expect(boiteBob.textContent).toContain("À reconnecter");
  expect(getByRole("button", { name: alice }).textContent).not.toContain(
    "À reconnecter",
  );
});

it("retient pour la boîte quittée la page d’où l’avatar avait ouvert la page de compte", async () => {
  const page = { chemin: "/fil/atelier", retour: "/reception" };
  const vue = await ouvrir(undefined, false, { retour: page.chemin, page });
  fireEvent.click(vue.getByRole("button", { name: bob }));
  await waitFor(() => expect(onglet.allerDansBoite).toHaveBeenCalled());
  expect(onglet.memoriserPage).toHaveBeenCalledWith(1, page);
});
