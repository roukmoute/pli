import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { ApiError } from "../sync/api";
import type { AccesRecyclage, EtatRecyclage } from "../sync/recyclage";
import { ConfirmerGeste } from "./Confirmation";
import Recyclage, { ExclusionRecyclage } from "./Recyclage";

function acces(etat: Partial<EtatRecyclage> = {}) {
  const lu: EtatRecyclage = {
    flux: null,
    regles: [{ genre: "domaine", cible: "exemple.test", jours: 90 }],
    suggestions: ["noa@exemple.test", "zoe@ailleurs.test"],
    presentation_lue: false,
    ...etat,
  };
  return {
    lire: vi.fn(async () => lu),
    regler: vi.fn(async () => 0),
    exclu: vi.fn(async () => false),
    exclure: vi.fn(async (_fil: string, exclu: boolean) => exclu),
    classerPresentation: vi.fn(async () => 100),
    lirePresentation: vi.fn(async () => {}),
  } satisfies AccesRecyclage;
}

it("règle le Flux et annonce les fils recyclés aussitôt", async () => {
  const a = acces();
  a.regler
    .mockResolvedValueOnce(3)
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(1);
  const vue = render(() => <Recyclage acces={a} />);
  const flux = (await vue.findByLabelText(
    "Recycler le Flux après",
  )) as HTMLSelectElement;
  expect(flux.value).toBe("");
  expect(flux.parentElement?.hasAttribute("data-active")).toBe(false);
  expect(Array.from(flux.options, (o) => o.textContent)).toEqual([
    "Ne pas recycler",
    "30 jours",
    "90 jours",
    "2 ans",
  ]);
  fireEvent.change(flux, { target: { value: "30" } });
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Réglages du recyclage enregistrés. 3 fils déjà plus anciens partent aussitôt à la Corbeille.",
    ),
  );
  expect(a.regler).toHaveBeenCalledWith("flux", "", 30);
  // Une période réglée se retire par « Ne pas recycler ».
  const regle = vue.getByRole("combobox", {
    name: "exemple.test",
  }) as HTMLSelectElement;
  expect(regle.value).toBe("90");
  expect(regle.parentElement?.getAttribute("data-active")).toBe("oui");
  fireEvent.change(regle, { target: { value: "" } });
  await waitFor(() =>
    expect(a.regler).toHaveBeenLastCalledWith("domaine", "exemple.test", null),
  );
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Réglages du recyclage enregistrés.",
    ),
  );
  // Un seul fil recyclé aussitôt s’annonce au singulier.
  fireEvent.change(flux, { target: { value: "90" } });
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Réglages du recyclage enregistrés. 1 fil déjà plus ancien part aussitôt à la Corbeille.",
    ),
  );
});

it("ajoute une adresse ou un domaine, proposés parmi les correspondants fréquents", async () => {
  const a = acces();
  const vue = render(() => <Recyclage acces={a} />);
  const cible = (await vue.findByLabelText(
    "Adresse ou domaine",
  )) as HTMLInputElement;
  expect(vue.getAllByRole("button", { name: /Configurer/ })).toHaveLength(2);
  fireEvent.click(
    vue.getByRole("button", { name: /Configurer zoe@ailleurs.test/ }),
  );
  await waitFor(() => expect(cible.value).toBe("zoe@ailleurs.test"));
  expect(document.activeElement).toBe(vue.getByLabelText("Recycler après"));
  fireEvent.change(vue.getByLabelText("Recycler après"), {
    target: { value: "730" },
  });
  fireEvent.click(await vue.findByRole("button", { name: "Ajouter" }));
  await waitFor(() =>
    expect(a.regler).toHaveBeenCalledWith("adresse", "zoe@ailleurs.test", 730),
  );
  await waitFor(() => expect(cible.value).toBe(""));
  // Sans nom avant l’@, la cible est un domaine ; la période choisie reste la même.
  fireEvent.input(cible, { target: { value: "@lettres.test" } });
  fireEvent.click(await vue.findByRole("button", { name: "Ajouter" }));
  await waitFor(() =>
    expect(a.regler).toHaveBeenLastCalledWith("domaine", "@lettres.test", 730),
  );
  // Une fois l’ajout fait, le champ se vide ; vide, il n’envoie rien.
  await waitFor(() => expect(cible.value).toBe(""));
  if (!cible.form) throw Error("Formulaire absent");
  fireEvent.submit(cible.form);
  expect(a.regler).toHaveBeenCalledTimes(2);
});

it("explique le recyclage et signale des réglages indisponibles", async () => {
  const a = acces();
  const vue = render(() => <Recyclage acces={a} />);
  const questions = await vue.findByRole("region", {
    name: "Questions fréquentes",
  });
  await vue.findByLabelText("Recycler le Flux après");
  expect(within(questions).getAllByRole("group")).toHaveLength(6);
  // Les réglages lus, rien n’est signalé.
  expect(
    vue.queryByText(
      "Les réglages du recyclage sont indisponibles. Réessayez dans un instant.",
    ),
  ).toBeNull();
  a.regler.mockRejectedValueOnce(new Error("hors ligne"));
  fireEvent.change(vue.getByLabelText("Recycler le Flux après"), {
    target: { value: "90" },
  });
  await vue.findByText(
    "Les réglages du recyclage sont indisponibles. Réessayez dans un instant.",
  );
  // Un réglage qui aboutit efface le signalement.
  fireEvent.change(vue.getByLabelText("Recycler le Flux après"), {
    target: { value: "30" },
  });
  await waitFor(() =>
    expect(
      vue.queryByText(
        "Les réglages du recyclage sont indisponibles. Réessayez dans un instant.",
      ),
    ).toBeNull(),
  );
});

it("signale des réglages qui ne se lisent pas", async () => {
  const a = acces();
  a.lire.mockRejectedValueOnce(new Error("hors ligne"));
  const vue = render(() => <Recyclage acces={a} />);
  await vue.findByText(
    "Les réglages du recyclage sont indisponibles. Réessayez dans un instant.",
  );
});

it("filtre les suggestions par nom ou adresse et permet d’annuler avant d’ajouter", async () => {
  const a = acces({ noms: { "zoe@ailleurs.test": "Zoé Exemple" } });
  const vue = render(() => <Recyclage acces={a} />);
  const cible = (await vue.findByLabelText(
    "Adresse ou domaine",
  )) as HTMLInputElement;
  expect(vue.getByText("Zoé Exemple")).toBeTruthy();
  fireEvent.input(cible, { target: { value: "ZOE EXEM" } });
  await vue.findByText("Correspondants trouvés");
  expect(vue.getAllByRole("button", { name: /Configurer/ })).toHaveLength(1);
  fireEvent.input(cible, { target: { value: "noa@" } });
  expect(await vue.findByText("noa@exemple.test")).toBeTruthy();
  expect(vue.queryByText("Zoé Exemple")).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(cible.value).toBe(""));
  expect(document.activeElement).toBe(cible);
  expect(a.regler).not.toHaveBeenCalled();
});

it("garde la saisie lors d’une erreur et permet de recharger les réglages", async () => {
  const a = acces();
  a.regler
    .mockRejectedValueOnce(new ApiError(422, "cible", "invalide"))
    .mockRejectedValueOnce(new ApiError(500, "panne", "indisponible"));
  const vue = render(() => <Recyclage acces={a} />);
  const cible = (await vue.findByLabelText(
    "Adresse ou domaine",
  )) as HTMLInputElement;
  fireEvent.input(cible, { target: { value: "zoe@" } });
  fireEvent.click(await vue.findByRole("button", { name: "Ajouter" }));
  await vue.findByText("Saisissez une adresse complète ou un domaine valide.");
  expect(cible.value).toBe("zoe@");
  fireEvent.click(await vue.findByRole("button", { name: "Ajouter" }));
  await vue.findByText(
    "Les réglages du recyclage sont indisponibles. Réessayez dans un instant.",
  );
  fireEvent.click(vue.getByRole("button", { name: "Réessayer" }));
  await waitFor(() => expect(a.lire).toHaveBeenCalledTimes(2));
  expect(vue.queryByRole("alert")).toBeNull();
});

it("exclut un fil du recyclage depuis son menu, puis l’y rend", async () => {
  const a = acces();
  const confirmer = vi.fn();
  const vue = render(() => (
    <ConfirmerGeste value={() => confirmer}>
      <ExclusionRecyclage fil="fil-1" acces={a} />
    </ConfirmerGeste>
  ));
  const bouton = vue.getByRole("button", {
    name: "Ne pas recycler automatiquement",
  });
  await waitFor(() => expect(bouton.hasAttribute("disabled")).toBe(false));
  expect(bouton.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(bouton);
  await waitFor(() => expect(bouton.getAttribute("aria-pressed")).toBe("true"));
  expect(a.exclure).toHaveBeenCalledWith("fil-1", true);
  await waitFor(() =>
    expect(confirmer.mock.calls).toEqual([[{ avis: "recyclingExcluded" }]]),
  );
  a.exclure.mockRejectedValueOnce(new Error("hors ligne"));
  fireEvent.click(bouton);
  await waitFor(() => expect(a.exclure).toHaveBeenCalledTimes(2));
  // Un refus rend l’état d’avant.
  await waitFor(() => expect(bouton.getAttribute("aria-pressed")).toBe("true"));
  expect(confirmer).toHaveBeenCalledTimes(1);
  fireEvent.click(bouton);
  await waitFor(() =>
    expect(confirmer).toHaveBeenLastCalledWith({ avis: "recyclingIncluded" }),
  );
});

it("ne permet pas un deuxième réglage tant que le premier est en cours", async () => {
  const a = acces();
  const attente = reponseRetenue<number>();
  a.regler.mockReturnValueOnce(attente.promise);
  const vue = render(() => <Recyclage acces={a} />);
  const flux = await vue.findByLabelText("Recycler le Flux après");
  const regles = flux.closest("fieldset");
  expect(regles?.disabled).toBe(false);
  fireEvent.change(flux, { target: { value: "30" } });
  await waitFor(() => expect(regles?.disabled).toBe(true));
  attente.resolve(0);
  await waitFor(() => expect(regles?.disabled).toBe(false));
  expect(a.regler).toHaveBeenCalledOnce();
});
