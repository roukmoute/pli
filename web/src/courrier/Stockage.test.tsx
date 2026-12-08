import { fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { EtatStockage } from "./Stockage";

const indisponible =
  "Le stockage local est indisponible. La lecture continue dans cet onglet.";
const plein =
  "Le stockage de cet appareil est plein. Pli a libéré les lectures gardées hors ligne. Enregistrez vos brouillons en ligne pour ne rien perdre.";

function disque(estPlein: boolean, sature: boolean, evince = false) {
  const [p] = createSignal(estPlein);
  const [s] = createSignal(sature);
  return { plein: p, sature: s, evince };
}

it("ne dit rien sans incident et annonce un stockage indisponible", () => {
  for (const etat of [undefined, disque(false, false)]) {
    const vue = render(() => (
      <EtatStockage disque={etat} enregistrer={vi.fn()} />
    ));
    expect(vue.queryByRole("status")).toBeNull();
    vue.unmount();
  }
  const vue = render(() => (
    <EtatStockage disque={disque(false, true)} enregistrer={vi.fn()} />
  ));
  expect(vue.getByRole("status").textContent).toBe(indisponible);
  expect(vue.queryByRole("button")).toBeNull();
});

it("un stockage plein propose d’enregistrer les brouillons en ligne et en donne l’issue", async () => {
  let terminer!: (obstacle?: string) => void;
  const enregistrer = vi.fn(
    () =>
      new Promise<string | undefined>((resolve) => {
        terminer = resolve;
      }),
  );
  const vue = render(() => (
    <EtatStockage disque={disque(true, true)} enregistrer={enregistrer} />
  ));
  vue.getByText(plein);
  expect(vue.queryByText(indisponible)).toBeNull();
  const bouton = vue.getByRole("button", {
    name: "Enregistrer les brouillons en ligne",
  }) as HTMLButtonElement;
  expect(bouton.disabled).toBe(false);
  fireEvent.click(bouton);
  flush();
  expect(bouton.disabled).toBe(true);
  fireEvent.click(bouton);
  expect(enregistrer).toHaveBeenCalledTimes(1);
  terminer();
  await vue.findByText("Vos brouillons sont enregistrés en ligne.");
  expect(bouton.disabled).toBe(false);
  const attente =
    "Votre brouillon attend d’être enregistré. Réessayez après la reconnexion.";
  fireEvent.click(bouton);
  flush();
  expect(
    vue.queryByText("Vos brouillons sont enregistrés en ligne."),
  ).toBeNull();
  terminer(attente);
  await vue.findByText(attente);
  expect(enregistrer).toHaveBeenCalledTimes(2);
});

it("dit que le navigateur a effacé les copies gardées sur l’appareil", () => {
  const vue = render(() => (
    <EtatStockage disque={disque(false, false, true)} enregistrer={vi.fn()} />
  ));
  expect(vue.getByRole("status").textContent).toBe(
    "Le navigateur a effacé les copies gardées sur cet appareil. Pli relit le courrier depuis le serveur.",
  );
});
