import { fireEvent, render, waitFor } from "@solidjs/testing-library";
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
  choisirBoite: vi.fn(),
  retirerBoite: vi.fn(),
}));
vi.mock("../sync/onglet", () => ({
  allerDansBoite: vi.fn(),
  annoncerRetrait: vi.fn(),
  effacerPosition: vi.fn(),
  confirmerBoite: vi.fn(),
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
  vi.mocked(api.retirerBoite).mockResolvedValue(session);
});
afterEach(() => vi.restoreAllMocks());
async function ouvrir(
  sauve = vi
    .fn<() => Promise<string | undefined>>()
    .mockResolvedValue(undefined),
  toutes = false,
) {
  const fermer = vi.fn();
  const vue = render(() => (
    <Boites
      compte={1}
      toutes={toutes}
      adresse={alice}
      textes={labels.fr}
      fermer={fermer}
      echec={false}
      conserver={sauve}
      aEnregistrer={() => false}
      enregistrer={vi.fn()}
    />
  ));
  // Le résumé se nomme par son texte visible ; l’avatar se tait.
  const sommaire = vue
    .getByText(toutes ? "Toutes les boîtes" : alice, {
      selector: "summary > span",
    })
    .closest("summary") as HTMLElement;
  expect(sommaire.hasAttribute("aria-label")).toBe(false);
  fireEvent.click(sommaire);
  await waitFor(() => expect(api.lireComptes).toHaveBeenCalled());
  return { ...vue, sauve, fermer, sommaire };
}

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
  expect(onglet.memoriserPage).toHaveBeenCalledWith(1);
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

it("demande les identifiants, garde le formulaire après un refus et passe à la boîte vérifiée", async () => {
  const vue = await ouvrir();
  fireEvent.click(vue.getByRole("button", { name: "Ajouter une boîte" }));
  fireEvent.input(await vue.findByLabelText("Adresse de messagerie"), {
    target: { value: bob },
  });
  fireEvent.input(await vue.findByLabelText("Secret de messagerie"), {
    target: { value: "recette" },
  });
  vi.mocked(api.ajouterBoite).mockRejectedValueOnce(
    new ApiError(401, "identifiants_invalides", "Adresse ou secret incorrect."),
  );
  const envoyer = vue.getByRole("button", { name: "Rattacher la boîte" });
  const form = envoyer.closest("form") as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await vue.findByText("Adresse ou secret incorrect.");
  expect(api.ajouterBoite).toHaveBeenCalledTimes(1);
  expect(api.ajouterBoite).toHaveBeenCalledWith(bob, "recette");
  fireEvent.submit(envoyer.closest("form") as HTMLFormElement);
  await waitFor(() =>
    expect(onglet.allerDansBoite).toHaveBeenCalledWith(2, "toutes"),
  );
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
  fireEvent.click(vue.getByText(labels.fr.close));
  expect(vue.fermer).toHaveBeenCalled();
  fireEvent.keyDown(vue.sommaire, { key: "Escape" });
  expect(vue.sommaire.closest("details")?.open).toBe(false);
  expect(document.activeElement).toBe(vue.sommaire);
  vi.mocked(api.lireComptes).mockRejectedValue(new Error("hors ligne"));
  fireEvent.click(vue.sommaire);
  await vue.findByText("La liste des boîtes est indisponible.");
});

it.each([
  ["screenHistory", "/historique-du-tri"],
  ["rules", "/regles"],
  ["absenceTitle", "/absence"],
  ["settings", "/reglages"],
] as const)(
  "referme le menu de l’avatar quand on ouvre %s",
  async (cle, adresse) => {
    const vue = await ouvrir();
    expect(vue.getAllByRole("link")).toHaveLength(4);
    const lien = vue.getByRole("link", { name: t(cle) });
    expect(lien.getAttribute("href")).toBe(adresse);
    lien.addEventListener("click", (e) => e.preventDefault(), {
      once: true,
    });
    expect(vue.sommaire.closest("details")?.open).toBe(true);
    fireEvent.click(lien);
    expect(vue.sommaire.closest("details")?.open).toBe(false);
  },
);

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
