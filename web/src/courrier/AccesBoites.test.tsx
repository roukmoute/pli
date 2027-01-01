import { createRouter } from "@solidjs/router";
import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import * as cache from "../sync/cache";
import * as onglet from "../sync/onglet";
import * as api from "../sync/session";
import { AccesBoites } from "./AccesBoites";
import { creerSuiviBoites } from "./BandeauAbsence";
import { ETIQUETTE_MODIFIEE } from "./Etiquettes";

const alice = "alice@recette.test";
const bob = "bob@recette.test";
const toutes = "Toutes les boîtes";
const comptes = {
  gestion: false,
  boites: [
    { id: 1, adresse: alice },
    { id: 2, adresse: bob, nom: "Bob Martin", libelle: "Perso", couleur: 3 },
  ],
};
const session = { account_id: 2, address: bob, expires_at: 2222222222 };

afterEach(() => {
  vi.restoreAllMocks();
  onglet.choisirReception("toutes");
  history.replaceState(null, "", "/");
});

function monter(chemin = "/reception", lire = vi.fn(async () => comptes)) {
  history.replaceState({ retour: "/flux" }, "", chemin);
  const suivi = creerSuiviBoites(lire);
  const conserver = vi
    .fn<() => Promise<string | undefined>>()
    .mockResolvedValue(undefined);
  const verifier = vi.spyOn(api, "lireSession").mockResolvedValue(session);
  const basculer = vi
    .spyOn(cache, "basculerAppareil")
    .mockResolvedValue(undefined);
  const partir = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  const memoriser = vi
    .spyOn(onglet, "memoriserPage")
    .mockImplementation(() => {});
  const Routeur = createRouter({
    routes: [{ path: "*path", component: () => null }],
  });
  const vue = render(() => (
    <Routeur>
      {() => (
        <AccesBoites
          compte={1}
          adresse={alice}
          plusieurs
          listeReunie={[
            "/reception",
            "/flux",
            "/repondre-plus-tard",
            "/recherche",
          ].includes(location.pathname)}
          suivi={suivi}
          conserver={conserver}
        />
      )}
    </Routeur>
  ));
  const avatar = vue.getByRole("button", { name: /^Boîtes · / });
  const ouvrir = async () => {
    fireEvent.click(avatar);
    return within(
      await vue.findByRole("navigation", { name: "Afficher le courrier de…" }),
    );
  };
  return {
    ...vue,
    avatar,
    ouvrir,
    lire,
    verifier,
    conserver,
    basculer,
    partir,
    memoriser,
  };
}

it("ouvre le menu au clavier et revient au rond sans modifier la sélection des fils", async () => {
  const vue = monter();
  const menu = await vue.ouvrir();
  const ensemble = menu.getByRole("button", { name: toutes, current: true });
  const adresse = await menu.findByRole("button", { name: bob });
  const reglages = menu.getByRole("link");
  expect(reglages.getAttribute("href")).toBe("/compte");
  expect(ensemble.querySelectorAll("svg")).toHaveLength(2);
  expect(adresse.querySelector("[data-couleur='3']")).toBeTruthy();
  expect(adresse.querySelector("small")?.textContent).toBe("Perso");
  expect(adresse.querySelector("svg")).toBeNull();
  expect(vue.avatar.getAttribute("aria-expanded")).toBe("true");
  for (const [touche, cible] of [
    ["ArrowDown", ensemble],
    ["ArrowDown", menu.getByRole("button", { name: alice })],
    ["ArrowUp", ensemble],
    ["ArrowUp", vue.avatar],
    ["ArrowUp", reglages],
    ["ArrowDown", vue.avatar],
    ["ArrowDown", ensemble],
    ["Escape", vue.avatar],
  ] as const) {
    fireEvent.keyDown(document.activeElement as Element, { key: touche });
    expect(document.activeElement).toBe(cible);
  }
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  expect(vue.avatar.getAttribute("aria-expanded")).toBe("false");
  expect(fireEvent.keyDown(vue.avatar, { key: "ArrowDown" })).toBe(true);
  expect(vue.partir).not.toHaveBeenCalled();
});

it("actualise une étiquette après personnalisation et garde le nom d’envoi séparé", async () => {
  const vue = monter();
  const menu = await vue.ouvrir();
  await menu.findByText("Perso");
  vue.lire.mockResolvedValue({
    gestion: true,
    boites: [
      { id: 1, adresse: alice },
      {
        id: 2,
        adresse: bob,
        nom: "Bob Martin",
        libelle: "Travail",
        couleur: 0,
      },
      { id: 9, adresse: "une-adresse-vraiment-tres-longue-ici@recette.test" },
    ],
  });
  fireEvent(window, new Event(ETIQUETTE_MODIFIEE));
  const pro = await menu.findByText("Travail");
  expect(pro.closest("small")?.dataset.couleur).toBe("0");
  const autre = menu
    .getByRole("button", { name: /une-adresse/ })
    .querySelector("small");
  expect(autre?.dataset.couleur).toBe("2");
  expect(autre?.textContent).toBe("une-adresse-vraiment-tres-longue");
  expect(menu.getByText("alice").closest("small")?.dataset.couleur).toBe("0");
  vue.unmount();
  fireEvent(window, new Event(ETIQUETTE_MODIFIEE));
  expect(vue.lire).toHaveBeenCalledTimes(2);
});

it("se replie au clic extérieur, sur l’avatar ou quand le focus sort, sans relire les comptes", async () => {
  const vue = monter();
  const menu = await vue.ouvrir();
  const adresse = await menu.findByRole("button", { name: alice });
  fireEvent.pointerDown(adresse);
  flush();
  expect(vue.getByRole("navigation")).toBeTruthy();
  fireEvent.pointerDown(vue.avatar);
  flush();
  expect(vue.getByRole("navigation")).toBeTruthy();
  fireEvent.click(vue.avatar);
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  const second = await vue.ouvrir();
  // Le premier panneau ne doit plus traiter ce clic comme un clic extérieur.
  fireEvent.pointerDown(second.getByRole("button", { name: bob }));
  flush();
  expect(vue.getByRole("navigation")).toBeTruthy();
  document.body.addEventListener("pointerdown", (e) => e.stopPropagation(), {
    once: true,
  });
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  await vue.ouvrir();
  fireEvent.focusOut(vue.avatar, { relatedTarget: document.body });
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  expect(vue.lire).toHaveBeenCalledTimes(1);
});

it("laisse les réglages accessibles pendant une panne et recharge les adresses sur demande", async () => {
  const attente = reponseRetenue<typeof comptes>();
  const lire = vi
    .fn(async () => comptes)
    .mockRejectedValueOnce(Error("indisponible"))
    .mockReturnValueOnce(attente.promise);
  const vue = monter("/flux", lire);
  const menu = await vue.ouvrir();
  await menu.findByRole("alert");
  expect(menu.getByRole("link")).toBeTruthy();
  fireEvent.click(menu.getByRole("button", { name: "Réessayer" }));
  await menu.findByRole("status");
  attente.resolve(comptes);
  await menu.findByRole("button", { name: bob });
  expect(menu.queryByRole("alert")).toBeNull();
  expect(menu.queryByRole("status")).toBeNull();
});

it.each([
  ["/reception", "/reception/boite"],
  ["/flux", "/flux"],
  ["/fil/lettre", "/reception/boite"],
  ["/fichiers?expediteur=a%40recette.test", "/fichiers"],
  ["/fichiers/mes-fichiers?boite=1", "/fichiers/mes-fichiers"],
  [
    "/recherche?requete=noa&boite=1&perimetre=reception",
    "/recherche?requete=noa&perimetre=reception",
  ],
  ["/repondre-plus-tard?liste&boite=1", "/repondre-plus-tard?liste"],
  ["/repondre-plus-tard", "/repondre-plus-tard"],
])(
  "depuis %s, conserve la rédaction et rejoint la seconde boîte dans %s",
  async (chemin, cible) => {
    const vue = monter(chemin);
    const menu = await vue.ouvrir();
    fireEvent.click(await menu.findByRole("button", { name: bob }));
    await waitFor(() => expect(vue.partir).toHaveBeenCalledWith(2, cible));
    expect(vue.verifier).toHaveBeenCalledWith(2);
    expect(vue.conserver).toHaveBeenCalledOnce();
    expect(vue.basculer).toHaveBeenCalledWith(session);
    expect(vue.memoriser).toHaveBeenCalledWith(1);
    expect(onglet.receptionDeLOnglet()).toBe("filtre");
  },
);

it.each(["/fil/lettre", "/fichiers", "/fichiers/mes-fichiers"])(
  "la boîte cochée garde %s et Toutes les boîtes ramène à la Réception",
  async (chemin) => {
    const vue = monter(chemin);
    const menu = await vue.ouvrir();
    fireEvent.click(
      await menu.findByRole("button", { name: alice, current: true }),
    );
    await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
    expect(location.pathname).toBe(chemin);
    fireEvent.click((await vue.ouvrir()).getByRole("button", { name: toutes }));
    await waitFor(() => expect(location.pathname).toBe("/reception"));
    expect(vue.verifier).not.toHaveBeenCalled();
  },
);

it.each([
  ["/reception", "/reception/boite"],
  ["/flux", "/flux"],
  ["/flux?boite=1", "/flux?boite=1"],
  ["/repondre-plus-tard?liste", "/repondre-plus-tard?liste"],
])(
  "filtre localement la boîte déjà active depuis %s et revient à toutes",
  async (chemin, filtre) => {
    const vue = monter(chemin);
    const focus = vi.spyOn(vue.avatar, "focus");
    const menu = await vue.ouvrir();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockClear();
    fireEvent.click(await menu.findByRole("button", { name: alice }));
    await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(location.pathname + location.search).toBe(filtre);
    expect(onglet.receptionDeLOnglet()).toBe("filtre");
    const retour = await vue.ouvrir();
    expect(
      retour.getByRole("button", { name: alice, current: true }),
    ).toBeTruthy();
    fireEvent.click(retour.getByRole("button", { name: toutes }));
    await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
    expect(location.pathname + location.search).toBe(chemin);
    expect(onglet.receptionDeLOnglet()).toBe("toutes");
    expect(vue.verifier).not.toHaveBeenCalled();
    expect(vue.partir).not.toHaveBeenCalled();
  },
);

it("garde la destination de retour en rouvrant les réglages depuis le compte", async () => {
  const vue = monter("/compte");
  fireEvent.click((await vue.ouvrir()).getByRole("link"));
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  expect(history.state.retour).toBe("/flux");
});

it("garde la page si la boîte est inaccessible ou que le brouillon n’est pas à l’abri", async () => {
  const vue = monter();
  vue.verifier.mockRejectedValueOnce(Error("hors ligne"));
  vue.conserver.mockResolvedValueOnce("Transfert en cours.");
  const menu = await vue.ouvrir();
  const bouton = await menu.findByRole("button", { name: bob });
  fireEvent.click(bouton);
  await menu.findByText("Cette boîte est indisponible. Réessayez.");
  fireEvent.click(bouton);
  await menu.findByText("Transfert en cours.");
  expect(vue.basculer).not.toHaveBeenCalled();
  expect(vue.partir).not.toHaveBeenCalled();
  expect(onglet.receptionDeLOnglet()).toBe("toutes");
});

it("annule une bascule encore en vérification quand le menu se ferme", async () => {
  const vue = monter();
  const attente = reponseRetenue<api.Session>();
  vue.verifier.mockReturnValue(attente.promise);
  const menu = await vue.ouvrir();
  const bouton = await menu.findByRole("button", { name: bob });
  fireEvent.click(bouton);
  await waitFor(() => expect(bouton.hasAttribute("disabled")).toBe(true));
  fireEvent.click(bouton);
  expect(vue.verifier).toHaveBeenCalledOnce();
  fireEvent(window, new Event("blur"));
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  attente.resolve(session);
  await attente.promise;
  await Promise.resolve();
  expect(vue.basculer).not.toHaveBeenCalled();
  expect(vue.partir).not.toHaveBeenCalled();
});

it("reste sur la boîte visible si le menu est fermé pendant la préparation du cache", async () => {
  const vue = monter();
  const attente = reponseRetenue<undefined>();
  vue.basculer.mockReturnValue(attente.promise);
  const menu = await vue.ouvrir();
  fireEvent.click(await menu.findByRole("button", { name: bob }));
  await waitFor(() => expect(vue.basculer).toHaveBeenCalledOnce());
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(vue.queryByRole("navigation")).toBeNull());
  attente.resolve(undefined);
  await attente.promise;
  expect(vue.memoriser).not.toHaveBeenCalled();
  expect(vue.partir).not.toHaveBeenCalled();
});
