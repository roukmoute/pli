import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../i18n";
import type { Contenu } from "../sync/brouillons-api";
import { creerEnvoi } from "../sync/envoi";
import { CommandeEnvoi, EtatEnvoi } from "./Envoi";

const contenu: Contenu = {
  destinataires: {
    to: [{ address: "bob@recette.test", name: null }],
    cc: [],
    bcc: [],
  },
  texte: "Bonjour",
  html: "",
  objet: "",
};
const dialogue = HTMLDialogElement.prototype;
const ouverture = Object.getOwnPropertyDescriptor(dialogue, "showModal");
beforeEach(() => {
  if (!ouverture)
    Object.defineProperty(dialogue, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
});
afterEach(() => {
  if (!ouverture) Reflect.deleteProperty(dialogue, "showModal");
  sessionStorage.clear();
});
it("laisse la rédaction silencieuse et demande la confirmation avant de partir sans objet", async () => {
  const d = {
    id: () => "brouillon",
    contenu: () => contenu,
    piecesPretes: () => true,
    enregistrer: async () => ({ id: "brouillon", version: 1 }),
    classer: vi.fn(),
  };
  const poster = vi.fn(async () => ({
    id: "operation",
    etat: "refuse" as const,
  }));
  const envoi = creerEnvoi(d, { poster, lire: vi.fn() });
  const vue = render(() => <CommandeEnvoi envoi={envoi} />);
  const envoyer = vue.getByRole("button", { name: t("send") });
  expect(vue.queryByRole("status")).toBeNull();
  expect(vue.queryByRole("alert")).toBeNull();
  fireEvent.click(envoyer);
  await vue.findByRole("dialog", { name: t("sendEmptySubject") });
  fireEvent.click(vue.getByRole("button", { name: t("continueWriting") }));
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  expect(poster).not.toHaveBeenCalled();
  fireEvent.click(envoyer);
  fireEvent.click(
    await vue.findByRole("button", { name: t("sendWithoutSubject") }),
  );
  expect((await vue.findByRole("alert")).textContent).toBe(t("sendRefused"));
  expect(poster).toHaveBeenCalledTimes(1);
});
it("permet de vérifier un envoi après une coupure et distingue acceptation et résultat incertain", async () => {
  const d = {
    id: () => "brouillon",
    contenu: () => ({ ...contenu, objet: "Plan" }),
    piecesPretes: () => true,
    enregistrer: async () => ({ id: "brouillon", version: 2 }),
    classer: vi.fn(),
  };
  type Acces = NonNullable<Parameters<typeof creerEnvoi>[1]>;
  const lire = vi
    .fn<Acces["lire"]>()
    .mockResolvedValueOnce({ id: "recu", etat: "tentative" })
    .mockResolvedValueOnce({ id: "recu", etat: "accepte" })
    .mockResolvedValueOnce({ id: "recu", etat: "classe" });
  const poster = vi
    .fn<Acces["poster"]>()
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce({ id: "recu", etat: "incertain" });
  const envoi = creerEnvoi(d, { lire, poster });
  const vue = render(() => <EtatEnvoi envoi={envoi} />);
  await envoi.envoyer();
  expect((await vue.findByRole("status")).textContent).toBe(t("sendUnknown"));
  fireEvent.click(vue.getByRole("button", { name: t("sendVerify") }));
  await vue.findByText(t("sendQueued"));
  await envoi.verifier();
  await vue.findByText(t("sendAccepted"));
  await envoi.verifier();
  expect(vue.getByRole("status").textContent).toBe(t("sendAccepted"));
  envoi.arreter();
  vue.unmount();
  const autre = creerEnvoi(d, { lire, poster });
  await autre.envoyer();
  const alerte = render(() => <EtatEnvoi envoi={autre} />);
  expect((await alerte.findByRole("alert")).textContent).toBe(
    t("sendUncertain"),
  );
});
