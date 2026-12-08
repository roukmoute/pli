import { fireEvent, render, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Deconnexion } from "./Deconnexion";

// jsdom fournit HTMLDialogElement sans l’ouverture modale native du navigateur.
const prototypeDialogue = HTMLDialogElement.prototype;
const ouvertureNative = Object.getOwnPropertyDescriptor(
  prototypeDialogue,
  "showModal",
);
beforeAll(() => {
  if (!ouvertureNative)
    Object.defineProperty(prototypeDialogue, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
});
afterAll(() => {
  if (!ouvertureNative) Reflect.deleteProperty(prototypeDialogue, "showModal");
});

const attente =
  "Votre brouillon attend d’être enregistré. Réessayez après la reconnexion.";

function monter(
  aEnregistrer: boolean,
  enregistrer = vi.fn<() => Promise<string | undefined>>(),
) {
  const fermer = vi.fn(async (_bouton: HTMLButtonElement) => {});
  const vue = render(() => (
    <Deconnexion
      libelle="Se déconnecter"
      fermer={fermer}
      aEnregistrer={() => aEnregistrer}
      enregistrer={enregistrer}
    />
  ));
  const bouton = vue.getByRole("button", { name: "Se déconnecter" });
  const demander = () => {
    fireEvent.click(bouton);
    flush();
    return vue.getByRole("dialog", {
      name: "Un brouillon n’est pas enregistré en ligne",
    });
  };
  return { vue, fermer, enregistrer, bouton, demander };
}

it("se déconnecte d’emblée quand toute la saisie est en ligne", () => {
  const { vue, fermer, enregistrer, bouton } = monter(false);
  fireEvent.click(bouton);
  flush();
  expect(fermer).toHaveBeenCalledWith(bouton);
  expect(enregistrer).not.toHaveBeenCalled();
  expect(vue.queryByRole("dialog")).toBeNull();
});

it("propose d’enregistrer en ligne la saisie restée sur l’appareil, puis se déconnecte", async () => {
  let terminer!: (raison?: string) => void;
  const enregistrer = vi.fn(
    () =>
      new Promise<string | undefined>((resolve) => {
        terminer = resolve;
      }),
  );
  const { vue, fermer, bouton, demander } = monter(true, enregistrer);
  let dialogue = demander();
  within(dialogue).getByText(
    "Il n’est encore que sur cet appareil et disparaîtra à la déconnexion. Enregistrez-le en ligne pour le retrouver dans « Brouillons ».",
  );
  fireEvent.click(
    within(dialogue).getByRole("button", { name: "Rester connecté" }),
  );
  flush();
  expect(vue.queryByRole("dialog")).toBeNull();
  expect(fermer).not.toHaveBeenCalled();

  dialogue = demander();
  const sauver = within(dialogue).getByRole("button", {
    name: "L’enregistrer en ligne et se déconnecter",
  }) as HTMLButtonElement;
  const sansSauver = within(dialogue).getByRole("button", {
    name: "Se déconnecter sans l’enregistrer",
  }) as HTMLButtonElement;
  expect(sauver.disabled).toBe(false);
  fireEvent.click(sauver);
  flush();
  expect(sauver.disabled).toBe(true);
  expect(sansSauver.disabled).toBe(true);
  terminer(attente);
  expect((await vue.findByRole("alert")).textContent).toBe(attente);
  expect(sauver.disabled).toBe(false);
  expect(fermer).not.toHaveBeenCalled();

  fireEvent.click(sauver);
  flush();
  expect(vue.queryByRole("alert")).toBeNull();
  terminer();
  await vi.waitFor(() => expect(fermer).toHaveBeenCalledWith(bouton));
  flush();
  expect(vue.queryByRole("dialog")).toBeNull();
  expect(enregistrer).toHaveBeenCalledTimes(2);
});

it("se déconnecte sans enregistrer quand on le demande", () => {
  const { vue, fermer, enregistrer, bouton, demander } = monter(true);
  const dialogue = demander();
  fireEvent.click(
    within(dialogue).getByRole("button", {
      name: "Se déconnecter sans l’enregistrer",
    }),
  );
  flush();
  expect(fermer).toHaveBeenCalledWith(bouton);
  expect(enregistrer).not.toHaveBeenCalled();
  expect(vue.queryByRole("dialog")).toBeNull();
});
