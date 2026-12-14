import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../i18n";
import { ApiError } from "../sync/api";
import {
  creerReglagesRedaction,
  type Identite,
  type PreferencesRedaction,
  type Signature,
} from "../sync/identites";
import { creerKdrive } from "../sync/kdrive";
import { creerModeles } from "../sync/modeles";
import EcranReglages from "./Reglages";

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
});

const ALICE: Identite = {
  id: 1,
  nom: "Alice",
  adresse: "alice@recette.test",
  signature: { texte: "Alice", html: "<p>Alice</p>" },
  par_defaut: true,
};

function acces(identite = ALICE) {
  return {
    lister: vi.fn(async () => [identite]),
    modifier: vi.fn(
      async (
        id: number,
        nom: string,
        signature: Signature,
      ): Promise<Identite> => ({
        ...identite,
        id,
        nom,
        signature,
      }),
    ),
    preferences: vi.fn(
      async (): Promise<PreferencesRedaction> => ({
        format: "html",
        raccourci_envoi: false,
      }),
    ),
    regler: vi.fn(async (p: PreferencesRedaction) => p),
  };
}

function ouvrir(api = acces()) {
  const reglages = creerReglagesRedaction(api);
  // Sans modèle : la section des modèles reste muette.
  const modeles = creerModeles({
    lire: async () => [],
    creer: vi.fn(),
    modifier: vi.fn(),
    supprimer: vi.fn(),
  });
  // kDrive désactivé : sa section reste absente.
  const kdrive = creerKdrive({
    lire: async () => ({ active: false, liaison: null }),
    lier: vi.fn(),
    delier: vi.fn(),
    parcourir: vi.fn(),
  });
  const vue = render(() => (
    <EcranReglages reglages={reglages} modeles={modeles} kdrive={kdrive} />
  ));
  const nom = () =>
    vue.getByRole("textbox", { name: t("displayName") }) as HTMLInputElement;
  const coche = (nom: string) =>
    vue.getByRole(nom === t("sendShortcut") ? "checkbox" : "radio", {
      name: nom,
    }) as HTMLInputElement;
  // Comme entre deux gestes dans le navigateur, la saisie est vidée avant le clic.
  const enregistrer = () => {
    flush();
    fireEvent.click(vue.getByRole("button", { name: t("saveSettings") }));
  };
  return { vue, api, reglages, nom, coche, enregistrer };
}

it("montre l’identité, sa signature et la façon d’écrire de la boîte", async () => {
  const { vue, nom, coche } = ouvrir();
  expect(vue.getByRole("status").textContent).toBe(t("settingsLoading"));
  const signature = await vue.findByRole("textbox", { name: t("signature") });
  expect(signature.innerHTML).toBe("<p>Alice</p>");
  expect(
    vue.getByRole("group", {
      name: `${t("identitySettings")} · alice@recette.test`,
    }),
  ).toBeTruthy();
  expect(nom().value).toBe("Alice");
  expect(nom().maxLength).toBe(100);
  expect(
    [t("formatHtml"), t("formatText"), t("sendShortcut")].map(
      (libelle) => coche(libelle).checked,
    ),
  ).toEqual([true, false, false]);
});

it("reprend le texte d’une signature sans HTML dans l’éditeur", async () => {
  const { vue } = ouvrir(
    acces({ ...ALICE, signature: { texte: "A <b>\nB", html: "" } }),
  );
  const signature = await vue.findByRole("textbox", { name: t("signature") });
  expect(signature.innerHTML).toBe("A &lt;b&gt;<br>B");
});

it("n’enregistre que ce qui a changé et le partage aux rédactions", async () => {
  const { vue, api, reglages, nom, coche, enregistrer } = ouvrir();
  const signature = await vue.findByRole("textbox", { name: t("signature") });
  // Sans changement, rien ne part, et l’écran confirme.
  enregistrer();
  await vue.findByText(t("settingsSaved"));
  expect([api.modifier.mock.calls, api.regler.mock.calls]).toEqual([[], []]);
  // Un nom changé part seul, avec la signature inchangée.
  fireEvent.input(nom(), { target: { value: "Alice Martin" } });
  flush();
  expect(vue.queryByText(t("settingsSaved"))).toBeNull();
  enregistrer();
  await vue.findByText(t("settingsSaved"));
  expect(api.modifier.mock.calls).toEqual([
    [1, "Alice Martin", { texte: "Alice", html: "<p>Alice</p>" }],
  ]);
  expect(api.regler).not.toHaveBeenCalled();
  // La signature mise en forme part avec son texte.
  signature.innerHTML = "<p>Alice <b>Martin</b></p>";
  fireEvent.input(signature);
  // Le texte, puis le raccourci : seules les préférences changées partent ensuite.
  fireEvent.click(coche(t("formatText")));
  fireEvent.click(coche(t("sendShortcut")));
  enregistrer();
  await waitFor(() => expect(api.regler).toHaveBeenCalledTimes(1));
  await vue.findByText(t("settingsSaved"));
  expect(api.modifier.mock.calls[1]).toEqual([
    1,
    "Alice Martin",
    { texte: "Alice Martin", html: "<p>Alice <b>Martin</b></p>" },
  ]);
  expect(api.regler.mock.calls).toEqual([
    [{ format: "texte", raccourci_envoi: true, delai_annulation: 0 }],
  ]);
  expect(reglages.identites()[0].nom).toBe("Alice Martin");
  expect(reglages.preferences()).toEqual({
    format: "texte",
    raccourci_envoi: true,
    delai_annulation: 0,
  });
  expect(await reglages.modele()).toMatchObject({ format: "texte", html: "" });
  // Revenir au HTML ne repart que par les préférences.
  fireEvent.click(coche(t("formatHtml")));
  enregistrer();
  await waitFor(() => expect(api.regler).toHaveBeenCalledTimes(2));
  expect(api.regler.mock.calls[1]).toEqual([
    { format: "html", raccourci_envoi: true, delai_annulation: 0 },
  ]);
  expect(api.modifier).toHaveBeenCalledTimes(2);
  // Le délai d’annulation part seul, lui aussi.
  const delai = vue.getByRole("combobox", {
    name: t("undoDelay"),
  }) as HTMLSelectElement;
  expect(delai.value).toBe("0");
  expect([...delai.options].map((o) => o.textContent)).toEqual([
    t("undoDelayOff"),
    `5 ${t("undoDelaySeconds")}`,
    `10 ${t("undoDelaySeconds")}`,
    `20 ${t("undoDelaySeconds")}`,
    `30 ${t("undoDelaySeconds")}`,
  ]);
  fireEvent.change(delai, { target: { value: "20" } });
  enregistrer();
  await waitFor(() => expect(api.regler).toHaveBeenCalledTimes(3));
  expect(api.regler.mock.calls[2]).toEqual([
    { format: "html", raccourci_envoi: true, delai_annulation: 20 },
  ]);
  await waitFor(() =>
    expect(reglages.preferences()?.delai_annulation).toBe(20),
  );
  expect(api.modifier).toHaveBeenCalledTimes(2);
});

it("lit un délai d’annulation déjà réglé, et son absence comme aucun délai", async () => {
  const api = acces();
  api.preferences.mockResolvedValueOnce({
    format: "html",
    raccourci_envoi: false,
    delai_annulation: 10,
  });
  const { vue, enregistrer } = ouvrir(api);
  const delai = (await vue.findByRole("combobox", {
    name: t("undoDelay"),
  })) as HTMLSelectElement;
  expect(delai.value).toBe("10");
  enregistrer();
  await vue.findByText(t("settingsSaved"));
  expect(api.regler).not.toHaveBeenCalled();
  vue.unmount();
  const ancien = ouvrir();
  const aucun = (await ancien.vue.findByRole("combobox", {
    name: t("undoDelay"),
  })) as HTMLSelectElement;
  expect(aucun.value).toBe("0");
  ancien.enregistrer();
  await ancien.vue.findByText(t("settingsSaved"));
  expect(ancien.api.regler).not.toHaveBeenCalled();
});

it("explique un réglage refusé ou une panne, jusqu’au changement suivant", async () => {
  const api = acces();
  api.modifier.mockRejectedValueOnce(
    new ApiError(422, "reglage_invalide", "Réglage de rédaction invalide."),
  );
  api.regler.mockRejectedValueOnce(
    new ApiError(503, "service_indisponible", "Service indisponible."),
  );
  const { vue, nom, coche, enregistrer } = ouvrir(api);
  await vue.findByRole("textbox", { name: t("signature") });
  fireEvent.input(nom(), { target: { value: "Alice\u0007" } });
  enregistrer();
  flush();
  expect(
    (vue.getByRole("button", { name: t("saveSettings") }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect((await vue.findByRole("alert")).textContent).toBe(
    t("settingsRefused"),
  );
  fireEvent.input(nom(), { target: { value: "Alice" } });
  flush();
  expect(vue.queryByRole("alert")).toBeNull();
  fireEvent.click(coche(t("formatText")));
  enregistrer();
  expect((await vue.findByRole("alert")).textContent).toBe(
    t("settingsUnavailable"),
  );
  // Rien n’a été enregistré : l’essai suivant repart des réglages du serveur.
  fireEvent.click(coche(t("sendShortcut")));
  flush();
  expect(vue.queryByRole("alert")).toBeNull();
  enregistrer();
  await vue.findByText(t("settingsSaved"));
  expect(api.regler.mock.calls).toEqual([
    [{ format: "texte", raccourci_envoi: false, delai_annulation: 0 }],
    [{ format: "texte", raccourci_envoi: true, delai_annulation: 0 }],
  ]);
  // Le nom revenu à celui du serveur ne repart pas.
  expect(api.modifier).toHaveBeenCalledTimes(1);
});

it("annonce des réglages indisponibles", async () => {
  const api = acces();
  api.lister.mockRejectedValueOnce(new TypeError("Hors ligne"));
  const { vue } = ouvrir(api);
  expect((await vue.findByRole("alert")).textContent).toBe(
    t("settingsUnavailable"),
  );
  expect(vue.queryByRole("button", { name: t("saveSettings") })).toBeNull();
});
