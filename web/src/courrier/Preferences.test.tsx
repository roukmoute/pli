import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { fixe, libre, preferencesDeTest } from "../../tests/preferences";
import { ApiError } from "../sync/api";
import {
  type ChoixDuCompte,
  creerPreferences,
  lireAppareil,
  type Preferences,
} from "../sync/preferences";
import { ReglagesPreferences } from "./Preferences";

afterEach(() => {
  localStorage.clear();
});

function banc(
  depart: Preferences,
  regler = vi.fn(async (_choix: ChoixDuCompte) => depart),
) {
  const source = creerPreferences({ lire: vi.fn(async () => depart), regler });
  const vue = render(() => (
    <ReglagesPreferences source={source} stockage={localStorage} />
  ));
  // L’origine d’un réglage se lit avec sa commande, par aria-describedby.
  const origine = (commande: HTMLElement) =>
    document.getElementById(commande.getAttribute("aria-describedby") ?? "")
      ?.textContent;
  return { vue, source, regler, origine };
}

it("dit l’origine de chaque réglage, quand il prend effet, et fige ceux que l’instance a fixés", async () => {
  const { vue, origine } = banc(
    preferencesDeTest({
      format_horaire: fixe("12h"),
      lignes_par_page: libre(12, false),
      theme: fixe("sombre"),
    }),
  );
  const langue = (await vue.findByLabelText("Langue")) as HTMLSelectElement;
  expect(langue.value).toBe("");
  expect(langue.selectedOptions[0].textContent).toBe(
    "Valeur de l’instance (Français)",
  );
  expect(langue.disabled).toBe(false);
  expect(origine(langue)).toBe(
    "Valeur de l’instance · Prend effet tout de suite",
  );
  const format = vue.getByLabelText("Écriture des heures") as HTMLSelectElement;
  expect(format.disabled).toBe(true);
  expect(format.selectedOptions[0].textContent).toBe(
    "Valeur de l’instance (Sur 12 heures)",
  );
  expect(origine(format)).toBe(
    "Fixé par l’administration · Prend effet tout de suite",
  );
  const lignes = vue.getByLabelText("Fils par page") as HTMLInputElement;
  expect(lignes.value).toBe("12");
  expect(origine(lignes)).toBe(
    "Choisi pour cette boîte · Prend effet à la prochaine session",
  );
  const fuseau = vue.getByLabelText("Fuseau des dates") as HTMLSelectElement;
  expect(fuseau.selectedOptions[0].textContent).toBe("Celui de l’appareil");
  const theme = vue.getByLabelText("Thème") as HTMLSelectElement;
  expect(theme.disabled).toBe(true);
  expect(origine(theme)).toBe(
    "Fixé par l’administration · Prend effet tout de suite",
  );
  expect(
    (
      vue.getByLabelText(
        "Marquer une lettre comme lue à son ouverture",
      ) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    (
      vue.getByLabelText(
        "Après un classement, ouvrir le fil suivant plutôt que la liste",
      ) as HTMLInputElement
    ).checked,
  ).toBe(false);
});

it("enregistre les choix du compte sur le serveur, et ceux de l’appareil sur l’appareil", async () => {
  const enregistrees = preferencesDeTest({
    langue: libre("en", false),
    lignes_par_page: libre(15, false),
  });
  const { vue, source, regler, origine } = banc(
    preferencesDeTest(),
    vi.fn(async () => enregistrees),
  );
  fireEvent.change(await vue.findByLabelText("Langue"), {
    target: { value: "en" },
  });
  fireEvent.change(vue.getByLabelText("Fuseau des dates"), {
    target: { value: "Europe/Paris" },
  });
  fireEvent.input(vue.getByLabelText("Fils par page"), {
    target: { value: "15" },
  });
  fireEvent.click(
    vue.getByLabelText("Marquer une lettre comme lue à son ouverture"),
  );
  fireEvent.change(vue.getByLabelText("Densité des listes"), {
    target: { value: "compacte" },
  });
  const densite = vue.getByLabelText("Densité des listes");
  await waitFor(() =>
    expect(origine(densite)).toBe(
      "Choisi pour cet appareil · Prend effet tout de suite",
    ),
  );
  fireEvent.click(
    vue.getByRole("button", { name: "Enregistrer les préférences" }),
  );
  await vue.findByText("Préférences enregistrées.");
  expect(regler).toHaveBeenCalledWith({
    langue: "en",
    fuseau: "Europe/Paris",
    format_horaire: null,
    lignes_par_page: 15,
    lu_a_l_ouverture: false,
    lecture_en_serie: null,
  });
  expect(lireAppareil()).toEqual({ densite: "compacte" });
  expect(source.valeur()).toBe(enregistrees);
  // Vider le champ rend la taille de page à l’instance.
  fireEvent.input(vue.getByLabelText("Fils par page"), {
    target: { value: "" },
  });
  await waitFor(() =>
    expect(vue.queryByText("Préférences enregistrées.")).toBeNull(),
  );
  fireEvent.click(
    vue.getByRole("button", { name: "Enregistrer les préférences" }),
  );
  await vue.findByText("Préférences enregistrées.");
  expect(regler).toHaveBeenLastCalledWith(
    expect.objectContaining({ lignes_par_page: null }),
  );
});

it.each([
  [
    new ApiError(422, "reglage_invalide", ""),
    "Préférence refusée : choisissez de 1 à 100 fils par page et un fuseau connu.",
  ],
  [
    new ApiError(422, "reglage_verrouille", ""),
    "L’administration vient de fixer l’un de ces réglages : rechargez la page.",
  ],
  [
    new TypeError("réseau"),
    "Les préférences sont indisponibles. Réessayez dans un instant.",
  ],
])(
  "annonce un refus, un verrou posé entre-temps ou une panne",
  async (erreur, message) => {
    const { vue } = banc(
      preferencesDeTest(),
      vi.fn(async () => {
        throw erreur;
      }),
    );
    fireEvent.click(
      await vue.findByRole("button", { name: "Enregistrer les préférences" }),
    );
    expect((await vue.findByRole("alert")).textContent).toBe(message);
    expect(lireAppareil()).toEqual({});
  },
);

it("dit quand les préférences sont indisponibles", async () => {
  const source = creerPreferences({
    lire: vi.fn(async () => {
      throw new TypeError("réseau");
    }),
    regler: vi.fn(),
  });
  const vue = render(() => <ReglagesPreferences source={source} />);
  vue.getByText("Lecture des préférences…");
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Les préférences sont indisponibles. Réessayez dans un instant.",
  );
});
