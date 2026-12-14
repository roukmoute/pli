import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import { ApiError } from "../sync/api";
import { type ContenuModele, creerModeles, type Modele } from "../sync/modeles";
import type { Redaction } from "../sync/redaction";
import type { Inserer } from "./Editeur";
import { ModelesRedaction, ReglagesModeles } from "./Modeles";

ouvrirLesDialogues();

afterEach(() => {
  vi.restoreAllMocks();
});

const RELANCE: Modele = {
  id: "m1",
  nom: "Relance",
  objet: "Votre devis",
  texte: "Où en est le devis ?",
  html: "<p>Où en est le devis ?</p>",
  modifie: 1,
};

function acces(liste: Modele[] = [RELANCE]) {
  return {
    lire: vi.fn(async () => liste),
    creer: vi.fn(async (c: ContenuModele) => ({ ...c, id: "m2", modifie: 2 })),
    modifier: vi.fn(async (id: string, c: ContenuModele) => ({
      ...c,
      id,
      modifie: 3,
    })),
    supprimer: vi.fn(async (_id: string) => {}),
  };
}

/** Une rédaction réduite à ce que les modèles en lisent et en changent. */
function redaction(contenu: { objet: string; texte: string; html: string }) {
  return {
    contenu: () => contenu,
    modifier: vi.fn(),
  } as unknown as Redaction & { modifier: ReturnType<typeof vi.fn> };
}

function rediger(
  contenu: { objet: string; texte: string; html: string },
  api = acces(),
) {
  const brouillon = redaction(contenu);
  const inserer = vi.fn();
  const objet = Object.assign(document.createElement("input"), {
    value: contenu.objet,
  });
  const modeles = creerModeles(api);
  const vue = render(() => (
    <ModelesRedaction
      redaction={brouillon}
      modeles={modeles}
      inserer={() => inserer}
      objet={() => objet}
    />
  ));
  return { vue, brouillon, inserer, objet, api };
}

it("insère un modèle dans un brouillon vide, avec son objet", async () => {
  const { vue, brouillon, inserer, objet, api } = rediger({
    objet: "",
    texte: "",
    html: "",
  });
  // La liste se lit à l’ouverture de la rédaction, avant toute demande.
  await waitFor(() => expect(api.lire).toHaveBeenCalledTimes(1));
  fireEvent.click(vue.getByRole("button", { name: "Insérer un modèle" }));
  const boite = await vue.findByRole("dialog", { name: "Insérer un modèle" });
  fireEvent.click(
    await within(boite).findByRole("button", { name: "Relance" }),
  );
  expect(inserer).toHaveBeenCalledWith(
    { texte: "Où en est le devis ?", html: "<p>Où en est le devis ?</p>" },
    true,
  );
  expect(objet.value).toBe("Votre devis");
  expect(brouillon.modifier).toHaveBeenCalledWith({ objet: "Votre devis" });
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe("Modèle inséré : Relance"),
  );
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  expect(api.lire).toHaveBeenCalledTimes(1);
});

it("n’ouvre les modèles qu’une fois le corps prêt à les recevoir", async () => {
  const [corps, preparer] = createSignal<Inserer>();
  const brouillon = redaction({ objet: "", texte: "", html: "" });
  const modeles = creerModeles(acces());
  const vue = render(() => (
    <ModelesRedaction
      redaction={brouillon}
      modeles={modeles}
      inserer={corps}
      objet={() => undefined}
    />
  ));
  const bouton = vue.getByRole("button", {
    name: "Insérer un modèle",
  }) as HTMLButtonElement;
  // L’éditeur mis en forme se charge encore : un modèle choisi n’irait nulle part.
  expect(bouton.disabled).toBe(true);
  const inserer = vi.fn();
  preparer(() => inserer);
  await waitFor(() => expect(bouton.disabled).toBe(false));
  fireEvent.click(bouton);
  const boite = await vue.findByRole("dialog", { name: "Insérer un modèle" });
  fireEvent.click(
    await within(boite).findByRole("button", { name: "Relance" }),
  );
  expect(inserer).toHaveBeenCalledWith(
    { texte: RELANCE.texte, html: RELANCE.html },
    true,
  );
});

it("demande où insérer un modèle quand le brouillon a déjà du texte", async () => {
  for (const [choix, remplacer, objetAttendu] of [
    ["À l’emplacement du curseur", false, "Déjà là"],
    ["À la place du texte", true, "Votre devis"],
  ] as const) {
    const { vue, brouillon, inserer, objet } = rediger({
      objet: "Déjà là",
      texte: "Bonjour,",
      html: "<p>Bonjour,</p>",
    });
    fireEvent.click(vue.getByRole("button", { name: "Insérer un modèle" }));
    const boite = await vue.findByRole("dialog", { name: "Insérer un modèle" });
    fireEvent.click(
      await within(boite).findByRole("button", { name: "Relance" }),
    );
    await within(boite).findByText(
      "Le brouillon contient déjà du texte. Où insérer le modèle ?",
    );
    expect(inserer).not.toHaveBeenCalled();
    fireEvent.click(within(boite).getByRole("button", { name: choix }));
    expect(inserer).toHaveBeenCalledWith(
      expect.objectContaining({ texte: RELANCE.texte }),
      remplacer,
    );
    expect(objet.value).toBe(objetAttendu);
    expect(brouillon.modifier).toHaveBeenCalledTimes(remplacer ? 1 : 0);
    vue.unmount();
  }
});

it("enregistre le brouillon comme modèle, et dit un nom déjà pris", async () => {
  const api = acces();
  const { vue } = rediger(
    { objet: "Devis", texte: "Bonjour", html: "<p>Bonjour</p>" },
    api,
  );
  fireEvent.click(
    vue.getByRole("button", { name: "Enregistrer comme modèle" }),
  );
  const boite = await vue.findByRole("dialog", {
    name: "Enregistrer comme modèle",
  });
  const nom = within(boite).getByLabelText("Nom du modèle") as HTMLInputElement;
  // L’objet du brouillon propose un nom.
  expect(nom.value).toBe("Devis");
  api.creer.mockRejectedValueOnce(new ApiError(409, "nom_pris", "Pris."));
  fireEvent.click(within(boite).getByRole("button", { name: "Enregistrer" }));
  expect((await within(boite).findByRole("alert")).textContent).toBe(
    "Un autre modèle porte déjà ce nom.",
  );
  fireEvent.input(nom, { target: { value: "Devis signé" } });
  fireEvent.click(within(boite).getByRole("button", { name: "Enregistrer" }));
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Modèle enregistré : Devis signé",
    ),
  );
  expect(api.creer).toHaveBeenLastCalledWith({
    nom: "Devis signé",
    objet: "Devis",
    texte: "Bonjour",
    html: "<p>Bonjour</p>",
  });
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
});

it("dit qu’aucun modèle n’existe, ou que les modèles sont indisponibles", async () => {
  const vide = rediger({ objet: "", texte: "", html: "" }, acces([]));
  fireEvent.click(vide.vue.getByRole("button", { name: "Insérer un modèle" }));
  await vide.vue.findByText("Aucun modèle pour l’instant.");
  vide.vue.unmount();
  const api = acces();
  api.lire.mockRejectedValueOnce(new TypeError("réseau"));
  const panne = rediger({ objet: "", texte: "", html: "" }, api);
  fireEvent.click(panne.vue.getByRole("button", { name: "Insérer un modèle" }));
  expect((await panne.vue.findByRole("alert")).textContent).toBe(
    "Les modèles sont indisponibles. Réessayez dans un instant.",
  );
  // Fermée, la boîte ne laisse aucun modèle inséré.
  fireEvent.click(panne.vue.getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(panne.vue.queryByRole("dialog")).toBeNull());
  expect(panne.inserer).not.toHaveBeenCalled();
});

it("ouvre un modèle sans HTML avec ses lignes dans les réglages", async () => {
  const brut: Modele = {
    ...RELANCE,
    nom: "Brut",
    texte: "Bonjour,\nÀ demain <3",
    html: "",
  };
  const modeles = creerModeles(acces([brut]));
  const vue = render(() => <ReglagesModeles modeles={modeles} />);
  fireEvent.click(await vue.findByRole("button", { name: "Modifier Brut" }));
  const corps = await vue.findByRole("textbox", { name: "Corps du modèle" });
  // Une ligne par ligne, et le texte reste du texte.
  expect(corps.innerHTML).toBe("Bonjour,<br>À demain &lt;3");
});

it("modifie puis supprime un modèle depuis les réglages", async () => {
  const api = acces();
  const modeles = creerModeles(api);
  const vue = render(() => <ReglagesModeles modeles={modeles} />);
  fireEvent.click(await vue.findByRole("button", { name: "Modifier Relance" }));
  fireEvent.input(await vue.findByLabelText("Nom du modèle"), {
    target: { value: "Relance polie" },
  });
  fireEvent.input(vue.getByLabelText("Objet"), {
    target: { value: "Votre devis, encore" },
  });
  fireEvent.click(vue.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Modèle enregistré : Relance polie",
    ),
  );
  // Le corps garde ce que le modèle portait, faute d’avoir été changé.
  expect(api.modifier).toHaveBeenCalledWith("m1", {
    nom: "Relance polie",
    objet: "Votre devis, encore",
    texte: RELANCE.texte,
    html: RELANCE.html,
  });
  await vue.findByText("Relance polie");
  api.modifier.mockRejectedValueOnce(
    new ApiError(422, "modele_invalide", "Invalide."),
  );
  fireEvent.click(vue.getByRole("button", { name: "Modifier Relance polie" }));
  fireEvent.click(await vue.findByRole("button", { name: "Enregistrer" }));
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Un modèle porte un nom de 1 à 100 caractères, et un objet d’une ligne.",
  );
  fireEvent.click(vue.getByRole("button", { name: "Annuler" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer Relance polie" }),
  );
  fireEvent.click(await vue.findByRole("button", { name: "Annuler" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer Relance polie" }),
  );
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer le modèle" }),
  );
  await vue.findByText("Aucun modèle pour l’instant.");
  expect(api.supprimer).toHaveBeenCalledWith("m1");
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Modèle supprimé : Relance polie",
    ),
  );
});
