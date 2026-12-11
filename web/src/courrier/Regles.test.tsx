import { fireEvent, render, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n";
import type {
  AccesRegles,
  EtatRegles,
  Issue,
  Refus,
  Regle,
} from "../sync/regles";
import type { Etat } from "../sync/ressource";
import type { Dossier } from "../sync/vues";
import EcranRegles, {
  explication,
  libelle,
  resumeActions,
  resumeConditions,
} from "./Regles";

const dossier = (
  id: number,
  path: string,
  role: Dossier["role"] = null,
  selectable = true,
): Dossier => ({ id, path, delimiter: "/", role, hidden: false, selectable });
const catalogue: Etat<Dossier[]> = {
  statut: "pret",
  perime: false,
  valeur: [
    dossier(1, "INBOX", "inbox"),
    dossier(2, "Archive", "archive"),
    dossier(3, "Factures"),
    dossier(4, "Projets", null, false),
    dossier(5, "Projets/Lettres"),
  ],
};

const chargements = vi.fn(async () => {});
const dossiers = (etat: Etat<Dossier[]>) => ({
  etat: () => etat,
  charger: chargements,
});

function regle(nom: string, suite: Partial<Regle> = {}): Regle {
  return {
    name: nom,
    is_enabled: true,
    has_all_of: true,
    conditions: [{ property: "from", operator: "contains", value: `${nom}@` }],
    actions: [{ type: "move", value: "Factures" }],
    ...suite,
  };
}
const SANS_ACCES: EtatRegles = { hebergement: null, regles: [], relu_a: null };
const etat = (...liste: Regle[]): EtatRegles => ({
  hebergement: 4242,
  regles: liste,
  relu_a: Date.UTC(2026, 11, 11, 16, 57) / 1000,
});
const issue = (e: EtatRegles, refus: Refus | null = null): Issue => ({
  etat: e,
  refus,
});

function acces(depart: EtatRegles) {
  const reponse = async () => issue(depart);
  return {
    lire: vi.fn<AccesRegles["lire"]>(reponse),
    confier: vi.fn<AccesRegles["confier"]>(reponse),
    oublier: vi.fn<AccesRegles["oublier"]>(reponse),
    creer: vi.fn<AccesRegles["creer"]>(reponse),
    modifier: vi.fn<AccesRegles["modifier"]>(reponse),
    activer: vi.fn<AccesRegles["activer"]>(reponse),
    supprimer: vi.fn<AccesRegles["supprimer"]>(reponse),
    reordonner: vi.fn<AccesRegles["reordonner"]>(reponse),
  };
}
/** Un geste, puis l’écran à jour : Solid applique ses changements au vidage. */
const agir = {
  click(el: Element) {
    fireEvent.click(el);
    flush();
  },
  input(el: Element, init: object) {
    fireEvent.input(el, init);
    flush();
  },
  change(el: Element, init: object) {
    fireEvent.change(el, init);
    flush();
  },
  submit(el: Element) {
    fireEvent.submit(el);
    flush();
  },
};
async function attendre() {
  await vi.advanceTimersByTimeAsync(0);
  flush();
}
async function ouvrir(depart: EtatRegles) {
  const api = acces(depart);
  const vue = render(() => (
    <EcranRegles dossiers={dossiers(catalogue)} acces={api} />
  ));
  await attendre();
  return { api, vue };
}
function item(vue: ReturnType<typeof render>, nom: string) {
  const titre = vue.getByRole("heading", { level: 2, name: nom });
  const li = titre.closest("li");
  if (!li) throw new Error(`Règle ${nom} absente`);
  return within(li);
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("vocabulaire", () => {
  it("dit chaque valeur de l’API et garde une valeur inconnue", () => {
    const sujet = regle("Lettres", {
      has_all_of: false,
      conditions: [
        { property: "subject", operator: "not_contains", value: "pub" },
        { property: "x-inconnue", operator: "under", value: "3" },
      ],
      actions: [
        { type: "copy", value: "Projets/Lettres" },
        { type: "forward", value: "bob@recette.test" },
        { type: "flag_seen", value: null },
        { type: "stop" },
        { type: "archiver", value: "x" },
      ],
    });
    expect(resumeConditions(sujet)).toBe(
      "Objet ne contient pas « pub » ou x-inconnue est inférieure à « 3 »",
    );
    expect(resumeConditions(regle("a"))).toBe("Expéditeur contient « a@ »");
    expect(resumeActions(sujet, (c) => `[${c}]`)).toBe(
      "Copier dans [Projets/Lettres], Transférer à bob@recette.test, Marquer comme lu, Ne pas appliquer les règles suivantes, archiver x",
    );
    expect(
      [
        ["from", "is"],
        ["to", "not is"],
        ["cc", "begin"],
        ["reply-to", "not_begin"],
        ["body", "end"],
        ["size", "not end"],
        ["x-infomaniak-type", "matches"],
        ["subject", "not matches"],
        ["size", "over"],
      ].map(([c, o]) =>
        resumeConditions(
          regle("r", {
            conditions: [{ property: c, operator: o, value: "v" }],
          }),
        ),
      ),
    ).toEqual([
      "Expéditeur est « v »",
      "Destinataire n’est pas « v »",
      "Copie commence par « v »",
      "Adresse de réponse ne commence pas par « v »",
      "Corps finit par « v »",
      "Taille ne finit pas par « v »",
      "Type Infomaniak correspond à « v »",
      "Objet ne correspond pas à « v »",
      "Taille dépasse « v »",
    ]);
    expect(
      resumeActions(
        regle("r", {
          actions: [{ type: "move", value: "Factures" }, { type: "discard" }],
        }),
        (c) => c.toUpperCase(),
      ),
    ).toBe("Déplacer dans FACTURES, Supprimer le message");
    expect(libelle([["a_b", "rulesAnd"]], "a_b")).toBe("et");
  });

  it("explique chaque refus de l’hébergeur, sinon reprend le message du serveur", () => {
    const codes = {
      acces_absent: "rulesNoAccess",
      jeton_refuse: "rulesTokenRefused",
      droit_manquant: "rulesRightMissing",
      introuvable: "rulesNotFound",
      regle_refusee: "rulesRuleRefused",
      cadence_depassee: "rulesRateLimited",
      hebergeur_indisponible: "rulesHostDown",
    } as const;
    for (const [code, cle] of Object.entries(codes))
      expect(explication({ code, message: "serveur" })).toBe(t(cle));
    expect(explication({ code: "autre", message: "Du serveur." })).toBe(
      "Du serveur.",
    );
    expect(t("rulesRightMissing")).toContain("« Gérer les règles »");
  });
});

describe("accès à l’API", () => {
  it("explique où renseigner le jeton absent, puis le confie", async () => {
    chargements.mockClear();
    const { api, vue } = await ouvrir(SANS_ACCES);
    // Les dossiers proposés aux actions se chargent avec l’écran.
    expect(chargements).toHaveBeenCalledOnce();
    expect(vue.getByRole("heading", { level: 1 }).textContent).toBe(t("rules"));
    const formulaire = within(
      vue.getByRole("form", { name: t("rulesTokenTitle") }),
    );
    expect(formulaire.getByText(t("rulesTokenHelp"))).toBeTruthy();
    expect(t("rulesTokenHelp")).toContain("périmètre « mail »");
    expect(vue.queryByRole("button", { name: t("rulesNew") })).toBeNull();
    expect(formulaire.queryByRole("button", { name: t("cancel") })).toBeNull();
    api.confier.mockResolvedValueOnce(issue(etat()));
    agir.input(formulaire.getByLabelText(t("rulesToken")), {
      target: { value: "jeton" },
    });
    agir.input(formulaire.getByLabelText(t("rulesHosting")), {
      target: { value: "4242" },
    });
    agir.click(formulaire.getByRole("button", { name: t("rulesSaveAccess") }));
    await attendre();
    expect(api.confier).toHaveBeenCalledWith("jeton", 4242);
    expect(vue.queryByRole("form", { name: t("rulesTokenTitle") })).toBeNull();
    expect(vue.getByText(`${t("rulesHostingOf")} 4242`)).toBeTruthy();
    expect(vue.getByText(t("rulesNone"))).toBeTruthy();
    const relu = new Intl.DateTimeFormat("fr", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(Date.UTC(2026, 11, 11, 16, 57));
    expect(vue.getByText(`${t("rulesReadAt")} ${relu}`)).toBeTruthy();
  });

  it("change de jeton, y renonce, ou l’oublie", async () => {
    const { api, vue } = await ouvrir(etat(regle("Factures")));
    agir.click(vue.getByRole("button", { name: t("rulesReplaceAccess") }));
    const formulaire = within(
      vue.getByRole("form", { name: t("rulesTokenTitle") }),
    );
    expect(
      (formulaire.getByLabelText(t("rulesHosting")) as HTMLInputElement).value,
    ).toBe("4242");
    agir.click(formulaire.getByRole("button", { name: t("cancel") }));
    expect(vue.queryByRole("form", { name: t("rulesTokenTitle") })).toBeNull();
    // Un jeton refusé laisse le formulaire ouvert.
    agir.click(vue.getByRole("button", { name: t("rulesReplaceAccess") }));
    api.confier.mockResolvedValueOnce(
      issue(etat(), { code: "jeton_refuse", message: "" }),
    );
    agir.input(vue.getByLabelText(t("rulesToken")), {
      target: { value: "mauvais" },
    });
    agir.submit(vue.getByRole("form", { name: t("rulesTokenTitle") }));
    await attendre();
    expect(vue.getByRole("alert").textContent).toBe(t("rulesTokenRefused"));
    expect(vue.getByRole("form", { name: t("rulesTokenTitle") })).toBeTruthy();
    agir.click(
      within(vue.getByRole("form", { name: t("rulesTokenTitle") })).getByRole(
        "button",
        { name: t("cancel") },
      ),
    );
    api.oublier.mockResolvedValueOnce(issue(SANS_ACCES));
    agir.click(vue.getByRole("button", { name: t("rulesForgetAccess") }));
    await attendre();
    expect(api.oublier).toHaveBeenCalledOnce();
    expect(vue.queryByRole("alert")).toBeNull();
    expect(vue.queryByText(t("rulesNone"))).toBeNull();
    expect(vue.getByRole("form", { name: t("rulesTokenTitle") })).toBeTruthy();
  });

  it("annonce la lecture, puis une panne sans état", async () => {
    const api = acces(SANS_ACCES);
    api.lire.mockRejectedValueOnce(new Error("hors ligne"));
    const vue = render(() => (
      <EcranRegles dossiers={dossiers(catalogue)} acces={api} />
    ));
    expect(vue.getByRole("status").textContent).toBe(t("rulesLoading"));
    await attendre();
    expect(vue.getByRole("alert").textContent).toBe(t("rulesUnavailable"));
    expect(vue.queryByRole("status")).toBeNull();
  });
});

describe("liste des règles", () => {
  it("montre chaque règle dans l’ordre de l’hébergeur, avec ses conditions et ses actions", async () => {
    const { vue } = await ouvrir(
      etat(
        regle("Lettres", {
          actions: [{ type: "move", value: "Projets/Lettres" }],
        }),
        regle("Classement", {
          is_enabled: false,
          actions: [{ type: "copy", value: "Archive" }],
        }),
        regle("Ancien", { actions: [{ type: "move", value: "Disparu" }] }),
      ),
    );
    expect(
      vue.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Lettres", "Classement", "Ancien"]);
    const lettres = item(vue, "Lettres");
    expect(lettres.getByText("Expéditeur contient « Lettres@ »")).toBeTruthy();
    expect(lettres.getByText("Déplacer dans Projets/Lettres")).toBeTruthy();
    expect((lettres.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      true,
    );
    // Un dossier qui tient un rôle porte son nom d’usage ; un dossier disparu, son chemin.
    const classement = item(vue, "Classement");
    expect(classement.getByText(`Copier dans ${t("archives")}`)).toBeTruthy();
    expect((classement.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      false,
    );
    expect(item(vue, "Ancien").getByText("Déplacer dans Disparu")).toBeTruthy();
    expect(
      lettres.getByRole("button", { name: "Monter « Lettres »" }),
    ).toHaveProperty("disabled", true);
    expect(
      item(vue, "Ancien").getByRole("button", { name: "Descendre « Ancien »" }),
    ).toHaveProperty("disabled", true);
    expect(
      classement.getByRole("button", { name: "Monter « Classement »" }),
    ).toHaveProperty("disabled", false);
  });

  it("active, désactive et réordonne chez l’hébergeur, puis montre l’état relu", async () => {
    const { api, vue } = await ouvrir(etat(regle("A"), regle("B")));
    api.activer.mockResolvedValueOnce(
      issue(etat(regle("A", { is_enabled: false }), regle("B"))),
    );
    const caseA = item(vue, "A").getByRole("checkbox") as HTMLInputElement;
    agir.click(caseA);
    // Jusqu’à la relecture, la case garde l’état de l’hébergeur.
    expect(caseA.checked).toBe(true);
    expect(caseA.disabled).toBe(true);
    await attendre();
    expect(api.activer).toHaveBeenCalledWith("A", false);
    expect(caseA.checked).toBe(false);
    expect(caseA.disabled).toBe(false);

    api.reordonner.mockResolvedValueOnce(issue(etat(regle("B"), regle("A"))));
    agir.click(vue.getByRole("button", { name: "Monter « B »" }));
    await attendre();
    expect(api.reordonner).toHaveBeenLastCalledWith(["B", "A"]);
    expect(
      vue.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["B", "A"]);
    api.reordonner.mockResolvedValueOnce(issue(etat(regle("A"), regle("B"))));
    agir.click(vue.getByRole("button", { name: "Descendre « B »" }));
    await attendre();
    expect(api.reordonner).toHaveBeenLastCalledWith(["A", "B"]);
  });

  it("explique un refus de droits et garde l’état de l’hébergeur", async () => {
    const depart = etat(regle("A"), regle("B"));
    const { api, vue } = await ouvrir(depart);
    const relu = etat(regle("A"), regle("B"), regle("Banque"));
    api.activer.mockResolvedValueOnce(
      issue(relu, { code: "droit_manquant", message: "" }),
    );
    const caseA = item(vue, "A").getByRole("checkbox") as HTMLInputElement;
    agir.click(caseA);
    await attendre();
    expect(vue.getByRole("alert").textContent).toBe(t("rulesRightMissing"));
    expect(caseA.checked).toBe(true);
    expect(
      vue.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["A", "B", "Banque"]);
    // L’opération suivante, accordée, efface l’explication.
    agir.click(item(vue, "B").getByRole("checkbox"));
    await attendre();
    expect(vue.queryByRole("alert")).toBeNull();
  });

  it("supprime une règle après confirmation", async () => {
    const { api, vue } = await ouvrir(etat(regle("A"), regle("B")));
    const a = item(vue, "A");
    agir.click(a.getByRole("button", { name: "Supprimer « A »" }));
    const question = a.getByText(`${t("rulesDeleteConfirm")} « A » ?`);
    const confirmation = within(question.parentElement as HTMLElement);
    agir.click(confirmation.getByRole("button", { name: t("cancel") }));
    expect(a.queryByText(`${t("rulesDeleteConfirm")} « A » ?`)).toBeNull();
    agir.click(a.getByRole("button", { name: "Supprimer « A »" }));
    api.supprimer.mockResolvedValueOnce(issue(etat(regle("B"))));
    agir.click(
      within(
        a.getByText(`${t("rulesDeleteConfirm")} « A » ?`)
          .parentElement as HTMLElement,
      ).getByRole("button", { name: t("rulesDelete") }),
    );
    await attendre();
    expect(api.supprimer).toHaveBeenCalledWith("A");
    expect(
      vue.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["B"]);
    // Un refus garde la question ouverte.
    agir.click(item(vue, "B").getByRole("button", { name: "Supprimer « B »" }));
    api.supprimer.mockResolvedValueOnce(
      issue(etat(regle("B")), { code: "droit_manquant", message: "" }),
    );
    agir.click(
      within(
        vue.getByText(`${t("rulesDeleteConfirm")} « B » ?`)
          .parentElement as HTMLElement,
      ).getByRole("button", { name: t("rulesDelete") }),
    );
    await attendre();
    expect(vue.getByText(`${t("rulesDeleteConfirm")} « B » ?`)).toBeTruthy();
  });
});

describe("éditeur", () => {
  it("crée une règle sur l’expéditeur ou l’objet, une des conditions, vers un dossier choisi", async () => {
    const { api, vue } = await ouvrir(etat());
    agir.click(vue.getByRole("button", { name: t("rulesNew") }));
    const editeur = within(vue.getByRole("form", { name: t("rulesNew") }));
    expect(vue.queryByRole("button", { name: t("rulesNew") })).toBeNull();
    agir.input(editeur.getByLabelText(t("rulesName")), {
      target: { value: "  Lettres  " },
    });
    agir.input(editeur.getByRole("textbox", { name: "Valeur 1" }), {
      target: { value: "lettres@" },
    });
    // Le premier dossier proposé est choisi d’office : ni INBOX ni un simple parent.
    const cibles = editeur.getByRole("combobox", {
      name: "Dossier 1",
    }) as HTMLSelectElement;
    expect(
      within(cibles)
        .getAllByRole("option")
        .map((o) => [(o as HTMLOptionElement).value, o.textContent]),
    ).toEqual([
      ["Archive", t("archives")],
      ["Factures", "Factures"],
      ["Projets/Lettres", "Projets/Lettres"],
    ]);
    expect(cibles.value).toBe("Archive");
    // Une règle neuve exige toutes ses conditions et garde au moins une action.
    expect(
      (editeur.getByLabelText(t("rulesMatchAll")) as HTMLInputElement).checked,
    ).toBe(true);
    const retirer = (rang: number) =>
      editeur.getByRole("button", {
        name: `${t("rulesRemoveAction")} ${rang}`,
      });
    expect(retirer(1)).toHaveProperty("disabled", true);
    agir.change(cibles, { target: { value: "Projets/Lettres" } });
    agir.click(editeur.getByLabelText(t("rulesMatchAny")));
    agir.click(editeur.getByRole("button", { name: t("rulesAddCondition") }));
    agir.change(editeur.getByRole("combobox", { name: "Champ 2" }), {
      target: { value: "subject" },
    });
    agir.change(editeur.getByRole("combobox", { name: "Comparaison 2" }), {
      target: { value: "is" },
    });
    agir.input(editeur.getByRole("textbox", { name: "Valeur 2" }), {
      target: { value: "Lettre" },
    });
    agir.click(editeur.getByRole("button", { name: t("rulesAddAction") }));
    expect(retirer(1)).toHaveProperty("disabled", false);
    agir.change(editeur.getByRole("combobox", { name: "Action 2" }), {
      target: { value: "flag_seen" },
    });
    expect(editeur.queryByRole("combobox", { name: "Dossier 2" })).toBeNull();
    agir.click(editeur.getByLabelText(t("rulesEnabled")));
    const cree = regle("Lettres", {
      is_enabled: false,
      has_all_of: false,
      conditions: [
        { property: "from", operator: "contains", value: "lettres@" },
        { property: "subject", operator: "is", value: "Lettre" },
      ],
      actions: [
        { type: "move", value: "Projets/Lettres" },
        { type: "flag_seen" },
      ],
    });
    api.creer.mockResolvedValueOnce(issue(etat(cree)));
    agir.click(editeur.getByRole("button", { name: t("rulesSave") }));
    await attendre();
    expect(api.creer).toHaveBeenCalledWith(cree);
    expect(vue.queryByRole("form", { name: t("rulesNew") })).toBeNull();
    expect(
      item(vue, "Lettres").getByText(
        "Expéditeur contient « lettres@ » ou Objet est « Lettre »",
      ),
    ).toBeTruthy();
    expect(
      item(vue, "Lettres").getByText(
        "Déplacer dans Projets/Lettres, Marquer comme lu",
      ),
    ).toBeTruthy();
  });

  it("modifie une règle sans perdre ce que l’écran ne propose pas", async () => {
    const ancienne = regle("Ancienne", {
      has_all_of: false,
      conditions: [
        { property: "x-inconnue", operator: "not_contains", value: "pub" },
        { property: "to", operator: "contains", value: "moi@" },
      ],
      actions: [
        { type: "forward", value: "bob@recette.test" },
        { type: "move", value: "Disparu" },
        { type: "stop", value: null },
      ],
    });
    const { api, vue } = await ouvrir(etat(ancienne));
    agir.click(vue.getByRole("button", { name: "Modifier « Ancienne »" }));
    const editeur = within(vue.getByRole("form", { name: t("rulesEditing") }));
    expect(
      (editeur.getByLabelText(t("rulesMatchAny")) as HTMLInputElement).checked,
    ).toBe(true);
    const champ = editeur.getByRole("combobox", {
      name: "Champ 1",
    }) as HTMLSelectElement;
    expect(champ.value).toBe("x-inconnue");
    expect(
      (
        editeur.getByRole("combobox", {
          name: "Comparaison 1",
        }) as HTMLSelectElement
      ).value,
    ).toBe("not_contains");
    expect(
      (editeur.getByRole("textbox", { name: "Adresse 1" }) as HTMLInputElement)
        .value,
    ).toBe("bob@recette.test");
    expect(
      (
        editeur.getByRole("combobox", {
          name: "Dossier 2",
        }) as HTMLSelectElement
      ).value,
    ).toBe("Disparu");
    agir.input(editeur.getByRole("textbox", { name: "Adresse 1" }), {
      target: { value: "carole@recette.test" },
    });
    agir.click(
      editeur.getByRole("button", { name: `${t("rulesRemoveCondition")} 2` }),
    );
    expect(
      editeur.getByRole("button", { name: `${t("rulesRemoveCondition")} 1` }),
    ).toHaveProperty("disabled", true);
    agir.click(
      editeur.getByRole("button", { name: `${t("rulesRemoveAction")} 3` }),
    );
    agir.input(editeur.getByLabelText(t("rulesName")), {
      target: { value: "Nouvelle" },
    });
    api.modifier.mockResolvedValueOnce(
      issue(etat(regle("Nouvelle")), { code: "regle_refusee", message: "" }),
    );
    agir.submit(vue.getByRole("form", { name: t("rulesEditing") }));
    await attendre();
    expect(api.modifier).toHaveBeenCalledWith("Ancienne", {
      name: "Nouvelle",
      is_enabled: true,
      has_all_of: false,
      conditions: [
        { property: "x-inconnue", operator: "not_contains", value: "pub" },
      ],
      actions: [
        { type: "forward", value: "carole@recette.test" },
        { type: "move", value: "Disparu" },
      ],
    });
    // Refusée, la saisie reste ouverte pour être corrigée.
    expect(vue.getByRole("alert").textContent).toBe(t("rulesRuleRefused"));
    expect(vue.getByRole("form", { name: t("rulesEditing") })).toBeTruthy();
    agir.click(
      within(vue.getByRole("form", { name: t("rulesEditing") })).getByRole(
        "button",
        { name: t("cancel") },
      ),
    );
    expect(vue.queryByRole("form", { name: t("rulesEditing") })).toBeNull();
    expect(vue.getByRole("button", { name: t("rulesNew") })).toBeTruthy();
  });

  it("change l’action et sa cible, et propose un dossier vide sans dossier choisi", async () => {
    const vide: Etat<Dossier[]> = { statut: "chargement" };
    const api = acces(etat());
    const vue = render(() => (
      <EcranRegles dossiers={dossiers(vide)} acces={api} />
    ));
    await attendre();
    agir.click(vue.getByRole("button", { name: t("rulesNew") }));
    const editeur = within(vue.getByRole("form", { name: t("rulesNew") }));
    const cibles = editeur.getByRole("combobox", { name: "Dossier 1" });
    expect(
      within(cibles)
        .getAllByRole("option")
        .map((o) => (o as HTMLOptionElement).value),
    ).toEqual([""]);
    agir.change(editeur.getByRole("combobox", { name: "Action 1" }), {
      target: { value: "forward" },
    });
    expect(editeur.queryByRole("combobox", { name: "Dossier 1" })).toBeNull();
    agir.input(editeur.getByRole("textbox", { name: "Adresse 1" }), {
      target: { value: "bob@recette.test" },
    });
    agir.input(editeur.getByLabelText(t("rulesName")), {
      target: { value: "Transfert" },
    });
    agir.input(editeur.getByRole("textbox", { name: "Valeur 1" }), {
      target: { value: "x" },
    });
    agir.click(editeur.getByLabelText(t("rulesMatchAny")));
    agir.click(editeur.getByLabelText(t("rulesMatchAll")));
    agir.submit(vue.getByRole("form", { name: t("rulesNew") }));
    await attendre();
    expect(api.creer).toHaveBeenCalledWith(
      regle("Transfert", {
        conditions: [{ property: "from", operator: "contains", value: "x" }],
        actions: [{ type: "forward", value: "bob@recette.test" }],
      }),
    );
  });
});
