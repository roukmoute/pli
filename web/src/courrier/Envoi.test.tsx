import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../i18n";
import type { Contenu } from "../sync/brouillons-api";
import { creerEnvoi, type Recu } from "../sync/envoi";
import { CommandeEnvoi, EtatEnvoi, motifRefus, ReponsesRelais } from "./Envoi";

type Acces = NonNullable<Parameters<typeof creerEnvoi>[1]>;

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
  const envoi = creerEnvoi(d, {
    poster,
    lire: vi.fn(),
    decider: vi.fn(),
    annuler: vi.fn(),
  });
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
  const lire = vi
    .fn<Acces["lire"]>()
    .mockResolvedValueOnce({ id: "recu", etat: "tentative" })
    .mockResolvedValueOnce({ id: "recu", etat: "accepte" })
    .mockResolvedValueOnce({ id: "recu", etat: "classe" });
  const poster = vi
    .fn<Acces["poster"]>()
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce({ id: "recu", etat: "incertain" });
  const decider = vi.fn<Acces["decider"]>();
  const envoi = creerEnvoi(d, { lire, poster, decider, annuler: vi.fn() });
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
  const autre = creerEnvoi(d, { lire, poster, decider, annuler: vi.fn() });
  await autre.envoyer();
  const alerte = render(() => <EtatEnvoi envoi={autre} />);
  expect((await alerte.findByRole("alert")).textContent).toBe(
    t("sendUncertain"),
  );
});

const brouillon = {
  id: () => "brouillon",
  contenu: () => ({ ...contenu, objet: "Plan" }),
  piecesPretes: () => true,
  enregistrer: async () => ({ id: "brouillon", version: 3 }),
  classer: vi.fn(),
};
const reponses = [
  { adresse: "bob@recette.test", code: 250, texte: "ok" },
  { adresse: "carole@recette.test", code: 550, texte: "boite inconnue" },
  { adresse: "dave@recette.test", code: 251, texte: "relaye" },
];
function lignes(vue: ReturnType<typeof render>) {
  return vue
    .getAllByRole("listitem")
    .map((ligne) => ligne.textContent?.replace(/\s+/g, " "));
}

it("rend le brouillon avec le motif du refus et le refusé de chaque destinataire", async () => {
  const poster = vi.fn<Acces["poster"]>().mockResolvedValue({
    id: "recu",
    etat: "refuse",
    echec: "destinataire",
    destinataires: [reponses[1]],
  });
  const envoi = creerEnvoi(brouillon, {
    poster,
    lire: vi.fn(),
    decider: vi.fn(),
    annuler: vi.fn(),
  });
  const vue = render(() => <CommandeEnvoi envoi={envoi} />);
  fireEvent.click(vue.getByRole("button", { name: t("send") }));
  expect((await vue.findByRole("alert")).textContent).toBe(
    t("sendRefusedRecipients"),
  );
  vue.getByRole("list", { name: t("sendResponses") });
  expect(lignes(vue)).toEqual([
    `carole@recette.test${t("recipientRefused")} (550 boite inconnue)`,
  ]);
});

it("nomme chaque classe de refus, et le refus général sans classe", () => {
  const recu = (echec?: Recu["echec"]): Recu => ({
    id: "recu",
    etat: "refuse",
    echec,
  });
  expect(
    (
      [
        "identification",
        "destinataire",
        "taille",
        "temporaire",
        "definitive",
        undefined,
      ] as const
    ).map((echec) => motifRefus(recu(echec))),
  ).toEqual([
    t("sendRefusedIdentification"),
    t("sendRefusedRecipients"),
    t("sendRefusedSize"),
    t("sendRefusedTemporary"),
    t("sendRefused"),
    t("sendRefused"),
  ]);
  expect(motifRefus()).toBe(t("sendRefused"));
  const vide = render(() => <ReponsesRelais reponses={[]} />);
  expect(vide.queryByRole("list")).toBeNull();
});

it("nomme le refusé et les deux acceptés d’un envoi accepté", async () => {
  const poster = vi.fn<Acces["poster"]>().mockResolvedValue({
    id: "recu",
    etat: "accepte",
    destinataires: reponses,
  });
  const envoi = creerEnvoi(brouillon, {
    poster,
    lire: vi.fn(),
    decider: vi.fn(),
    annuler: vi.fn(),
  });
  const vue = render(() => <EtatEnvoi envoi={envoi} />);
  await envoi.envoyer();
  expect((await vue.findByRole("status")).textContent).toBe(t("sendAccepted"));
  expect(lignes(vue)).toEqual([
    `bob@recette.test${t("recipientAccepted")}`,
    `carole@recette.test${t("recipientRefused")} (550 boite inconnue)`,
    `dave@recette.test${t("recipientAccepted")}`,
  ]);
  envoi.arreter();
});

it("annonce l’heure du prochain essai d’un envoi ajourné", async () => {
  const essai = Date.UTC(2026, 11, 8, 9, 5) / 1000;
  const poster = vi.fn<Acces["poster"]>().mockResolvedValue({
    id: "recu",
    etat: "en_attente",
    echec: "temporaire",
    prochain_essai: essai,
  });
  const envoi = creerEnvoi(brouillon, {
    poster,
    lire: vi.fn(),
    decider: vi.fn(),
    annuler: vi.fn(),
  });
  const vue = render(() => <EtatEnvoi envoi={envoi} />);
  expect(vue.queryByText(t("sendDeferred"), { exact: false })).toBeNull();
  await envoi.envoyer();
  const annonce = await vue.findByText(t("sendDeferred"), { exact: false });
  const heure = annonce.querySelector("time");
  expect(heure?.getAttribute("datetime")).toBe("2026-12-08T09:05:00.000Z");
  expect(heure?.textContent).toMatch(/^\d{2}:05$/);
  envoi.arreter();
});

it("propose de confirmer ou de renvoyer un envoi à vérifier", async () => {
  const poster = vi.fn<Acces["poster"]>().mockResolvedValue({
    id: "recu",
    etat: "incertain",
    destinataires: [reponses[0]],
  });
  const decider = vi
    .fn<Acces["decider"]>()
    .mockResolvedValueOnce({ id: "recu", etat: "en_attente" })
    .mockResolvedValueOnce({ id: "recu", etat: "accepte" });
  const lire = vi
    .fn<Acces["lire"]>()
    .mockResolvedValue({ id: "recu", etat: "incertain" });
  const envoi = creerEnvoi(brouillon, {
    poster,
    lire,
    decider,
    annuler: vi.fn(),
  });
  const vue = render(() => <EtatEnvoi envoi={envoi} />);
  await envoi.envoyer();
  expect((await vue.findByRole("alert")).textContent).toBe(t("sendUncertain"));
  expect(lignes(vue)).toEqual([`bob@recette.test${t("recipientAccepted")}`]);
  fireEvent.click(vue.getByRole("button", { name: t("sendAgain") }));
  await vue.findByText(t("sendQueued"));
  const operation = poster.mock.calls[0][0].operation;
  expect(decider).toHaveBeenCalledExactlyOnceWith(operation, "retry");
  await envoi.verifier();
  fireEvent.click(await vue.findByRole("button", { name: t("sendConfirm") }));
  await vue.findByText(t("sendAccepted"));
  expect(decider).toHaveBeenLastCalledWith(operation, "confirm");
  envoi.arreter();
});
