import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { annonces } from "../components/Annonces";
import { ApiError } from "../sync/api";
import { Reconnexions } from "./Reconnexions";

const BOITES = [
  { id: 2, adresse: "bob@recette.test" },
  { id: 4, adresse: "carol@recette.test" },
];

function remplir(formulaire: HTMLElement, secret: string) {
  const champ = formulaire.querySelector("input") as HTMLInputElement;
  fireEvent.input(champ, { target: { value: secret } });
  fireEvent.submit(formulaire);
}

it("ne montre rien sans boîte à reconnecter", () => {
  const view = render(() => <Reconnexions />);
  expect(view.container.textContent).toBe("");
});

it("reconnecte une boîte sans toucher aux autres", async () => {
  const reconnecter = vi.fn(() => Promise.resolve());
  const annonce = vi.spyOn(annonces, "annoncer");
  const view = render(() => (
    <Reconnexions boites={BOITES} reconnecter={reconnecter} />
  ));
  const bob = view.getByRole("form", {
    name: "La messagerie refuse le secret enregistré de bob@recette.test",
  });
  view.getByRole("form", {
    name: "La messagerie refuse le secret enregistré de carol@recette.test",
  });
  expect(view.getAllByLabelText("Nouveau secret de messagerie")).toHaveLength(
    2,
  );
  remplir(bob, "nouveau-secret");
  await waitFor(() => expect(view.queryByText("bob@recette.test")).toBeNull());
  expect(reconnecter).toHaveBeenCalledExactlyOnceWith(2, "nouveau-secret");
  expect(annonce).toHaveBeenCalledWith("Boîte reconnectée : bob@recette.test");
  view.getByText("carol@recette.test");
  annonce.mockRestore();
});

it.each([
  [
    new ApiError(401, "identifiants_invalides", "Refus"),
    "La messagerie refuse aussi ce secret.",
  ],
  [
    new ApiError(503, "service_indisponible", "Panne"),
    "La connexion a été interrompue. Réessayez.",
  ],
  [new TypeError("réseau"), "La connexion a été interrompue. Réessayez."],
])(
  "dit pourquoi une reconnexion échoue et laisse réessayer (%s)",
  async (erreur, message) => {
    const reconnecter = vi
      .fn<(id: number, secret: string) => Promise<void>>()
      .mockRejectedValueOnce(erreur)
      .mockResolvedValueOnce(undefined);
    const view = render(() => (
      <Reconnexions boites={BOITES.slice(0, 1)} reconnecter={reconnecter} />
    ));
    const formulaire = view.getByRole("form");
    remplir(formulaire, "faux");
    expect((await view.findByRole("alert")).textContent).toBe(message);
    const bouton = view.getByRole("button", { name: "Reconnecter" });
    expect((bouton as HTMLButtonElement).disabled).toBe(false);
    remplir(formulaire, "bon");
    await waitFor(() => expect(view.queryByRole("form")).toBeNull());
    expect(reconnecter).toHaveBeenLastCalledWith(2, "bon");
  },
);

it("n’envoie qu’une reconnexion à la fois, bouton désactivé", async () => {
  let terminer!: () => void;
  const reconnecter = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        terminer = resolve;
      }),
  );
  const view = render(() => (
    <Reconnexions boites={BOITES.slice(0, 1)} reconnecter={reconnecter} />
  ));
  const formulaire = view.getByRole("form");
  const bouton = view.getByRole("button", {
    name: "Reconnecter",
  }) as HTMLButtonElement;
  expect(bouton.disabled).toBe(false);
  remplir(formulaire, "secret");
  remplir(formulaire, "secret");
  expect(reconnecter).toHaveBeenCalledOnce();
  await waitFor(() => expect(bouton.disabled).toBe(true));
  terminer();
  await waitFor(() => expect(view.queryByRole("form")).toBeNull());
});
