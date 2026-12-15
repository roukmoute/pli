import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { ApiError } from "../sync/api";
import type { FournisseurIdentite, VueFederation } from "../sync/servers";
import { type AccesFederationAdmin, ReglagesFederation } from "./Federation";

const DEX: FournisseurIdentite = {
  emetteur: "https://dex.example/dex",
  client: "pli",
  libelle: "Dex",
  retour: "https://pli.example/api/v1/federation/retour",
  creation: true,
};

function acces(vue: VueFederation | Error = { fournisseur: null }) {
  return {
    lire: vi.fn(() =>
      vue instanceof Error ? Promise.reject(vue) : Promise.resolve(vue),
    ),
    enregistrer: vi.fn(
      (_token: string, reglage: FournisseurIdentite & { secret?: string }) => {
        const { secret: _, ...fournisseur } = reglage;
        return Promise.resolve({ fournisseur });
      },
    ),
    retirer: vi.fn(() => Promise.resolve()),
  } satisfies AccesFederationAdmin;
}

function saisir(view: ReturnType<typeof render>, nom: string, valeur: string) {
  fireEvent.input(view.getByLabelText(nom), { target: { value: valeur } });
}

it("propose un premier fournisseur avec l’adresse de retour de ce webmail", async () => {
  const federation = acces();
  const view = render(() => (
    <ReglagesFederation token="jeton" acces={federation} />
  ));
  const secret = (await view.findByLabelText(
    "Secret client",
  )) as HTMLInputElement;
  expect(federation.lire).toHaveBeenCalledWith("jeton");
  expect(secret.required).toBe(true);
  expect(
    (
      view.getByLabelText(
        "Adresse de retour à déclarer chez le fournisseur",
      ) as HTMLInputElement
    ).value,
  ).toBe(`${location.origin}/api/v1/federation/retour`);
  expect((view.getByLabelText("La refuser") as HTMLInputElement).checked).toBe(
    true,
  );
  expect(
    view.queryByRole("button", { name: "Retirer le fournisseur" }),
  ).toBeNull();
  expect(view.queryByText(/Laissez le secret vide/)).toBeNull();
  saisir(view, "Nom affiché sur la page de connexion", " Dex ");
  saisir(view, "Émetteur", DEX.emetteur);
  saisir(view, "Identifiant client", "pli");
  saisir(view, "Secret client", "secret-fictif");
  saisir(view, "Adresse de retour à déclarer chez le fournisseur", DEX.retour);
  fireEvent.click(
    view.getByLabelText(
      "La rattacher à la première boîte dont elle prouve le secret",
    ),
  );
  fireEvent.submit(
    view.getByRole("button", { name: "Enregistrer le fournisseur" }),
  );
  await view.findByText("Fournisseur enregistré.");
  expect(federation.enregistrer).toHaveBeenCalledWith("jeton", {
    ...DEX,
    secret: "secret-fictif",
  });
  // Le secret ne reste pas dans le formulaire et n’est plus exigé.
  expect(secret.value).toBe("");
  await waitFor(() => expect(secret.required).toBe(false));
  view.getByText(
    "Laissez le secret vide pour garder celui qui est enregistré.",
  );
});

it("modifie un fournisseur sans renvoyer son secret, puis le retire", async () => {
  const federation = acces({ fournisseur: DEX });
  const view = render(() => (
    <ReglagesFederation token="jeton" acces={federation} />
  ));
  const libelle = (await view.findByLabelText(
    "Nom affiché sur la page de connexion",
  )) as HTMLInputElement;
  expect(libelle.value).toBe("Dex");
  expect(
    (
      view.getByLabelText(
        "La rattacher à la première boîte dont elle prouve le secret",
      ) as HTMLInputElement
    ).checked,
  ).toBe(true);
  fireEvent.click(view.getByLabelText("La refuser"));
  fireEvent.submit(
    view.getByRole("button", { name: "Enregistrer le fournisseur" }),
  );
  await view.findByText("Fournisseur enregistré.");
  expect(federation.enregistrer).toHaveBeenCalledWith("jeton", {
    ...DEX,
    creation: false,
  });
  fireEvent.click(view.getByRole("button", { name: "Retirer le fournisseur" }));
  await view.findByText("Fournisseur retiré.");
  expect(federation.retirer).toHaveBeenCalledWith("jeton");
  expect(libelle.isConnected ? libelle.value : "").toBe("");
  expect(
    view.queryByRole("button", { name: "Retirer le fournisseur" }),
  ).toBeNull();
});

it("montre le refus du serveur et garde la saisie", async () => {
  const federation = acces({ fournisseur: DEX });
  federation.enregistrer.mockRejectedValueOnce(
    new ApiError(422, "fournisseur_injoignable", "L’émetteur ne répond pas."),
  );
  const view = render(() => (
    <ReglagesFederation token="jeton" acces={federation} />
  ));
  await view.findByLabelText("Émetteur");
  saisir(view, "Émetteur", "https://autre.example");
  fireEvent.submit(
    await view.findByRole("button", { name: "Enregistrer le fournisseur" }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    "L’émetteur ne répond pas.",
  );
  expect((view.getByLabelText("Émetteur") as HTMLInputElement).value).toBe(
    "https://autre.example",
  );
  expect(view.queryByRole("status")).toBeNull();
});

it.each([[new Error("panne")]])(
  "dit qu’il ne peut pas lire le fournisseur (%s)",
  async (erreur) => {
    const federation = acces(erreur);
    const view = render(() => (
      <ReglagesFederation token="jeton" acces={federation} />
    ));
    expect((await view.findByRole("alert")).textContent).toBe(
      "Le fournisseur d’identité n’a pas pu être lu.",
    );
    expect(view.queryByLabelText("Émetteur")).toBeNull();
  },
);

it("dit qu’une opération a échoué sans réponse lisible", async () => {
  const federation = acces({ fournisseur: DEX });
  federation.retirer.mockRejectedValueOnce(new TypeError("réseau"));
  const view = render(() => (
    <ReglagesFederation token="jeton" acces={federation} />
  ));
  fireEvent.click(
    await view.findByRole("button", { name: "Retirer le fournisseur" }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    "L’opération n’a pas abouti. Réessayez.",
  );
});

it("désactive le formulaire le temps d’une opération, puis le rétablit", async () => {
  const federation = acces({ fournisseur: DEX });
  let terminer: (vue: { fournisseur: FournisseurIdentite }) => void = () => {};
  federation.enregistrer.mockImplementationOnce(
    () =>
      new Promise<{ fournisseur: FournisseurIdentite }>((resolve) => {
        terminer = resolve;
      }),
  );
  const view = render(() => (
    <ReglagesFederation token="jeton" acces={federation} />
  ));
  const bouton = await view.findByRole("button", {
    name: "Enregistrer le fournisseur",
  });
  const formulaire = bouton.closest("fieldset") as HTMLFieldSetElement;
  expect(formulaire.disabled).toBe(false);
  fireEvent.submit(bouton);
  await waitFor(() => expect(formulaire.disabled).toBe(true));
  terminer({ fournisseur: DEX });
  await view.findByText("Fournisseur enregistré.");
  expect(formulaire.disabled).toBe(false);
});
