import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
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

// Comme chez HEY, « Plus tard, à une heure programmée… » s’ouvre par la flèche d’« Envoyer ».
async function programmerDepuis(vue: ReturnType<typeof render>) {
  fireEvent.click(vue.getByRole("button", { name: t("sendOptions") }));
  fireEvent.click(await vue.findByRole("button", { name: t("sendLater") }));
}

it("programme l’envoi à l’heure du fuseau choisi et garde l’échéance pour un objet vide", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 12, 7, 0));
  const poster = vi
    .fn<Acces["poster"]>()
    .mockResolvedValue({ id: "recu", etat: "en_attente" });
  const envoi = creerEnvoi(
    { ...brouillon, contenu: () => contenu },
    { poster, lire: vi.fn(), decider: vi.fn(), annuler: vi.fn() },
  );
  const vue = render(() => <CommandeEnvoi envoi={envoi} programmable />);
  const ouvrir = () => programmerDepuis(vue);
  await ouvrir();
  let fenetre = await vue.findByRole("dialog", { name: t("scheduleTitle") });
  const remplir = (date: string, heure: string, fuseau: string) => {
    fireEvent.input(vue.getByLabelText(t("scheduleDate")), {
      target: { value: date },
    });
    fireEvent.input(vue.getByLabelText(t("scheduleTime")), {
      target: { value: heure },
    });
    fireEvent.change(vue.getByLabelText(t("scheduleTimeZone")), {
      target: { value: fuseau },
    });
    fireEvent.click(vue.getByRole("button", { name: t("scheduleConfirm") }));
  };
  // Une heure déjà passée, ou au-delà d’un an, reste dans la boîte de dialogue.
  for (const date of ["2026-12-12", "2027-12-13"]) {
    remplir(date, date === "2026-12-12" ? "07:59" : "09:30", "Europe/Paris");
    expect((await vue.findByRole("alert")).textContent).toBe(
      t("scheduleInvalid"),
    );
  }
  expect(poster).not.toHaveBeenCalled();
  remplir("2026-12-13", "09:30", "America/New_York");
  await waitFor(() => expect(fenetre.isConnected).toBe(false));
  // L’objet vide demande confirmation, qui garde l’échéance choisie.
  fireEvent.click(
    await vue.findByRole("button", { name: t("sendWithoutSubject") }),
  );
  await waitFor(() => expect(poster).toHaveBeenCalledTimes(1));
  expect(poster.mock.calls[0][0]).toMatchObject({
    sansObjet: true,
    echeance: Date.UTC(2026, 11, 13, 14, 30) / 1000,
    fuseau: "America/New_York",
  });
  // Renoncer ferme la boîte sans rien envoyer.
  envoi.renoncer();
  await ouvrir();
  fenetre = await vue.findByRole("dialog", { name: t("scheduleTitle") });
  fireEvent.click(vue.getByRole("button", { name: t("cancel") }));
  await waitFor(() => expect(fenetre.isConnected).toBe(false));
  expect(poster).toHaveBeenCalledTimes(1);
  envoi.arreter();
  vi.restoreAllMocks();
});

it("n’alerte qu’après une échéance refusée, et efface l’alerte dès qu’on la corrige", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 12, 7, 0));
  const envoi = creerEnvoi(
    { ...brouillon, contenu: () => contenu },
    { poster: vi.fn(), lire: vi.fn(), decider: vi.fn(), annuler: vi.fn() },
  );
  const vue = render(() => <CommandeEnvoi envoi={envoi} programmable />);
  await programmerDepuis(vue);
  await vue.findByRole("dialog", { name: t("scheduleTitle") });
  expect(vue.queryByRole("alert")).toBeNull();
  const heure = () => vue.getByLabelText(t("scheduleTime"));
  // Corriger l’heure, puis le fuseau, efface l’alerte d’une échéance déjà passée : la
  // veille, passée dans tous les fuseaux, quel que soit celui de la machine.
  for (const corriger of [
    () => fireEvent.input(heure(), { target: { value: "09:30" } }),
    () =>
      fireEvent.change(vue.getByLabelText(t("scheduleTimeZone")), {
        target: { value: "Europe/Paris" },
      }),
  ]) {
    fireEvent.input(vue.getByLabelText(t("scheduleDate")), {
      target: { value: "2026-12-11" },
    });
    fireEvent.input(heure(), { target: { value: "07:30" } });
    fireEvent.click(vue.getByRole("button", { name: t("scheduleConfirm") }));
    await vue.findByRole("alert");
    corriger();
    flush();
    expect(vue.queryByRole("alert")).toBeNull();
  }
  envoi.arreter();
  vi.restoreAllMocks();
});

it("propose par défaut le fuseau du navigateur, une heure plus tard", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 12, 7, 0));
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    timeZone: "Asia/Tokyo",
  } as Intl.ResolvedDateTimeFormatOptions);
  const envoi = creerEnvoi(brouillon, {
    poster: vi.fn(),
    lire: vi.fn(),
    decider: vi.fn(),
    annuler: vi.fn(),
  });
  const vue = render(() => <CommandeEnvoi envoi={envoi} programmable />);
  await programmerDepuis(vue);
  await vue.findByRole("dialog", { name: t("scheduleTitle") });
  expect(
    [t("scheduleDate"), t("scheduleTime"), t("scheduleTimeZone")].map(
      (nom) => (vue.getByLabelText(nom) as HTMLInputElement).value,
    ),
  ).toEqual(["2026-12-12", "17:00", "Asia/Tokyo"]);
  vi.restoreAllMocks();
});

it("affiche l’échéance dans son fuseau et annule l’envoi programmé", async () => {
  const echeance = Date.UTC(2026, 11, 12, 8, 0) / 1000;
  const poster = vi.fn<Acces["poster"]>().mockResolvedValue({
    id: "recu",
    etat: "en_attente",
    echeance,
    fuseau: "Europe/Paris",
  });
  const annuler = vi
    .fn<Acces["annuler"]>()
    .mockRejectedValueOnce(new TypeError("hors ligne"))
    .mockResolvedValue({ id: "recu", etat: "annule" });
  const lire = vi
    .fn<Acces["lire"]>()
    .mockResolvedValue({ id: "recu", etat: "en_attente", echeance });
  const envoi = creerEnvoi(brouillon, {
    poster,
    lire,
    decider: vi.fn(),
    annuler,
  });
  const vue = render(() => (
    <>
      <EtatEnvoi envoi={envoi} />
      <CommandeEnvoi envoi={envoi} />
    </>
  ));
  await envoi.envoyer({ echeance, fuseau: "Europe/Paris" });
  const statut = await vue.findByText(t("sendScheduledFor"), { exact: false });
  expect(statut.textContent).toMatch(
    /^Envoi programmé pour le samedi 12 décembre 2026.*09:00 \(Europe\/Paris\)$/,
  );
  expect(statut.querySelector("time")?.getAttribute("datetime")).toBe(
    "2026-12-12T08:00:00.000Z",
  );
  fireEvent.click(vue.getByRole("button", { name: t("cancelSend") }));
  expect((await vue.findByRole("alert")).textContent).toBe(
    t("cancelUnavailable"),
  );
  fireEvent.click(vue.getByRole("button", { name: t("cancelSend") }));
  await vue.findByText(t("sendCancelled"));
  expect(vue.queryByRole("button", { name: t("cancelSend") })).toBeNull();
  expect(annuler).toHaveBeenCalledTimes(2);
  envoi.arreter();
});

it("décompte le délai d’annulation et ne propose d’annuler qu’un envoi encore différé", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 12, 8, 0));
  const maintenant = Date.UTC(2026, 11, 12, 8, 0) / 1000;
  const poster = vi
    .fn<Acces["poster"]>()
    .mockResolvedValueOnce({
      id: "recu",
      etat: "en_attente",
      echeance: maintenant + 10,
    })
    .mockResolvedValueOnce({ id: "recu", etat: "en_attente" })
    .mockResolvedValueOnce({
      id: "recu",
      etat: "en_attente",
      prochain_essai: maintenant + 60,
    });
  const lire = vi.fn<Acces["lire"]>().mockReturnValue(new Promise(() => {}));
  const rendre = () => {
    const envoi = creerEnvoi(brouillon, {
      poster,
      lire,
      decider: vi.fn(),
      annuler: vi.fn(),
    });
    sessionStorage.clear();
    return { envoi, vue: render(() => <EtatEnvoi envoi={envoi} />) };
  };
  const differe = rendre();
  await differe.envoi.envoyer();
  expect(differe.vue.getByRole("timer").textContent).toBe(
    `${t("sendCountdown")} 10 ${t("secondsShort")}`,
  );
  await vi.advanceTimersByTimeAsync(3000);
  expect(differe.vue.getByRole("timer").textContent).toBe(
    `${t("sendCountdown")} 7 ${t("secondsShort")}`,
  );
  await vi.advanceTimersByTimeAsync(15_000);
  expect(differe.vue.getByRole("timer").textContent).toBe(
    `${t("sendCountdown")} 0 ${t("secondsShort")}`,
  );
  differe.vue.getByRole("button", { name: t("cancelSend") });
  differe.envoi.arreter();
  // Sans délai, l’envoi part tout de suite : rien à annuler.
  const immediat = rendre();
  await immediat.envoi.envoyer();
  expect(immediat.vue.getByRole("status").textContent).toBe(t("sendQueued"));
  expect(immediat.vue.queryByRole("button")).toBeNull();
  immediat.envoi.arreter();
  // Un essai repoussé peut encore être annulé.
  const repousse = rendre();
  await repousse.envoi.envoyer();
  repousse.vue.getByRole("button", { name: t("cancelSend") });
  repousse.envoi.arreter();
  vi.useRealTimers();
});

it("replie le menu en ouvrant la remontée, et Annuler la referme sans rien envoyer", async () => {
  const envoyer = vi.fn();
  const envoi = creerEnvoi(
    { ...brouillon, contenu: () => contenu },
    { poster: vi.fn(), lire: vi.fn(), decider: vi.fn(), annuler: vi.fn() },
  );
  const vue = render(() => (
    <CommandeEnvoi envoi={envoi} programmable envoyer={envoyer} />
  ));
  fireEvent.click(vue.getByRole("button", { name: t("sendOptions") }));
  fireEvent.click(await vue.findByRole("button", { name: t("sendBubbleUp") }));
  const fenetre = await vue.findByRole("dialog", { name: t("bubbleUpTitle") });
  // Le menu d’envoi s’est replié derrière la fenêtre.
  expect(
    vue.container.querySelector(`fieldset[aria-label="${t("sendOptions")}"]`),
  ).toBeNull();
  fireEvent.click(within(fenetre).getByRole("button", { name: t("cancel") }));
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  expect(envoyer).not.toHaveBeenCalled();
});

it("envoie maintenant et fait remonter le fil sans réponse, demain par défaut, à 9 h", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 31, 22, 30));
  const envoyer = vi.fn();
  const envoi = creerEnvoi(
    { ...brouillon, contenu: () => contenu },
    { poster: vi.fn(), lire: vi.fn(), decider: vi.fn(), annuler: vi.fn() },
  );
  const vue = render(() => (
    <CommandeEnvoi envoi={envoi} programmable envoyer={envoyer} />
  ));
  fireEvent.click(vue.getByRole("button", { name: t("sendOptions") }));
  fireEvent.click(await vue.findByRole("button", { name: t("sendBubbleUp") }));
  await vue.findByRole("dialog", { name: t("bubbleUpTitle") });
  // Demain par défaut, au plus tôt : le 31 décembre, c’est le 1er janvier suivant.
  const jour = vue.getByLabelText(t("bubbleUpDate")) as HTMLInputElement;
  expect([jour.value, jour.min]).toEqual(["2027-01-01", "2027-01-01"]);
  fireEvent.input(jour, { target: { value: "2027-02-03" } });
  fireEvent.click(vue.getByRole("button", { name: t("bubbleUpConfirm") }));
  expect(envoyer).toHaveBeenCalledWith({
    remonter: new Date(2027, 1, 3, 9).getTime() / 1000,
  });
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  vi.useRealTimers();
});
