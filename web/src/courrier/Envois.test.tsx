import { fireEvent, render, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../i18n";
import type { EnvoiListe, recus } from "../sync/envoi";
import { motifRefus } from "./Envoi";
import EcranEnvois from "./Envois";

type Acces = Pick<typeof recus, "lister" | "decider" | "annuler">;
// 9 h 05 le 8 décembre 2026 à l’heure locale : la date affichée ne dépend pas du fuseau.
const DATE = new Date(2026, 11, 8, 9, 5).getTime() / 1000;

function envoi(id: string, etat: EnvoiListe["etat"], suite = {}): EnvoiListe {
  return {
    id,
    etat,
    objet: `Objet ${id}`,
    date: DATE,
    adresses: ["bob@recette.test"],
    brouillon: `brouillon-${id}`,
    ...suite,
  };
}
function banc(...listes: EnvoiListe[][]) {
  const lister = vi.fn<Acces["lister"]>();
  for (const liste of listes) lister.mockResolvedValueOnce(liste);
  const decider = vi
    .fn<Acces["decider"]>()
    .mockResolvedValue({ id: "a", etat: "accepte" });
  const annuler = vi
    .fn<Acces["annuler"]>()
    .mockResolvedValue({ id: "a", etat: "annule" });
  const rouvrir = vi.fn();
  const vue = render(() => (
    <EcranEnvois acces={{ lister, decider, annuler }} rouvrir={rouvrir} />
  ));
  return { lister, decider, annuler, rouvrir, vue };
}
async function attendre() {
  await vi.advanceTimersByTimeAsync(0);
  flush();
}
function ligne(vue: ReturnType<typeof render>, objet: string) {
  const titre = vue.getByText(objet);
  const item = titre.closest("li");
  if (!item) throw new Error(`Envoi ${objet} absent`);
  return within(item);
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("annonce le chargement, puis une liste vide", async () => {
  const { vue } = banc([]);
  expect(vue.getByRole("status").textContent).toBe(t("sendsLoading"));
  expect(vue.getByRole("heading", { level: 1 }).textContent).toBe(t("sends"));
  await attendre();
  expect(vue.getByText(t("noSends"))).toBeTruthy();
  expect(vue.queryByRole("status")).toBeNull();
});

it("montre l’état de chaque envoi et la réponse du serveur à chaque destinataire", async () => {
  const { vue } = banc([
    envoi("a", "incertain", {
      destinataires: [{ adresse: "bob@recette.test", code: 250, texte: "ok" }],
    }),
    envoi("b", "refuse", {
      echec: "taille",
      destinataires: [
        { adresse: "bob@recette.test", code: 250, texte: "ok" },
        { adresse: "carole@recette.test", code: 550, texte: "inconnue" },
      ],
    }),
    envoi("c", "en_attente", {
      echec: "temporaire",
      prochain_essai: DATE,
      adresses: ["bob@recette.test", "dave@recette.test"],
    }),
    envoi("d", "classe", { objet: "" }),
    envoi("e", "tentative"),
    envoi("f", "accepte"),
  ]);
  await attendre();
  const liste = vue.getByRole("list", { name: t("sends") });
  expect(liste.children).toHaveLength(5);
  // L’envoi pas encore pris en charge est à part, avec ses commandes.
  expect(
    vue.getByRole("list", { name: t("pendingSends") }).children,
  ).toHaveLength(1);
  const a = ligne(vue, "Objet a");
  a.getByText(t("deliveryUncertain"));
  a.getByRole("list", { name: t("sendResponses") });
  a.getByRole("button", { name: t("sendConfirm") });
  a.getByRole("button", { name: t("sendAgain") });
  const date = vue.getByText("Objet a").closest("li")?.querySelector("time");
  expect(date?.getAttribute("datetime")).toBe(
    new Date(DATE * 1000).toISOString(),
  );
  expect(date?.textContent).toBe("8 déc. 2026, 09:05");
  const b = ligne(vue, "Objet b");
  b.getByText(t("sendRefusedShort"));
  b.getByText(motifRefus({ id: "b", etat: "refuse", echec: "taille" }));
  b.getByText(`${t("recipientRefused")} (550 inconnue)`);
  expect(b.queryByRole("button")).toBeNull();
  const c = ligne(vue, "Objet c");
  c.getByText(t("pending"));
  c.getByText(t("sendDeferred"), { exact: false });
  c.getByText("bob@recette.test, dave@recette.test");
  expect(c.queryByText(t("sendRefusedShort"))).toBeNull();
  ligne(vue, t("noSubject")).getByText(t("sendFiled"));
  ligne(vue, "Objet e").getByText(t("sendInProgress"));
  ligne(vue, "Objet f").getByText(t("acceptedByServer"));
});

it("relit la liste tant qu’un envoi peut changer, puis s’arrête", async () => {
  const { lister } = banc(
    [envoi("a", "en_attente")],
    [envoi("a", "accepte")],
    [envoi("a", "classe")],
  );
  await attendre();
  expect(lister).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2999);
  expect(lister).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(lister).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3000);
  expect(lister).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(30000);
  expect(lister).toHaveBeenCalledTimes(3);
});

it("confirme ou renvoie un envoi à vérifier, puis relit la liste", async () => {
  const incertain = [envoi("a", "incertain")];
  const { lister, decider, vue } = banc(incertain, incertain, incertain);
  await attendre();
  fireEvent.click(vue.getByRole("button", { name: t("sendConfirm") }));
  await attendre();
  expect(decider).toHaveBeenCalledExactlyOnceWith("a", "confirm");
  expect(lister).toHaveBeenCalledTimes(2);
  decider.mockRejectedValueOnce(new TypeError("coupure"));
  fireEvent.click(vue.getByRole("button", { name: t("sendAgain") }));
  await attendre();
  expect(decider).toHaveBeenLastCalledWith("a", "retry");
  expect(lister).toHaveBeenCalledTimes(3);
});

it("signale une liste indisponible, la recharge à la demande et garde la liste lue", async () => {
  const lister = vi
    .fn<Acces["lister"]>()
    .mockRejectedValueOnce(new TypeError("coupure"))
    .mockResolvedValueOnce([envoi("a", "en_attente")])
    .mockRejectedValueOnce(new TypeError("coupure"));
  const vue = render(() => (
    <EcranEnvois
      acces={{ lister, decider: vi.fn(), annuler: vi.fn() }}
      rouvrir={vi.fn()}
    />
  ));
  await attendre();
  const alerte = vue.getByRole("alert");
  expect(alerte.textContent).toContain(t("sendsError"));
  expect(vue.queryByRole("status")).toBeNull();
  fireEvent.click(within(alerte).getByRole("button", { name: t("retry") }));
  await attendre();
  expect(vue.queryByRole("alert")).toBeNull();
  vue.getByText("Objet a");
  await vi.advanceTimersByTimeAsync(3000);
  flush();
  vue.getByRole("alert");
  vue.getByText("Objet a");
  // Après un échec, seule la commande Réessayer relit la liste.
  await vi.advanceTimersByTimeAsync(30000);
  expect(lister).toHaveBeenCalledTimes(3);
});

it("cesse de relire la liste une fois l’écran quitté", async () => {
  const { lister, vue } = banc([envoi("a", "en_attente")]);
  await attendre();
  vue.unmount();
  await vi.advanceTimersByTimeAsync(30000);
  expect(lister).toHaveBeenCalledTimes(1);
  let rendre!: (liste: EnvoiListe[]) => void;
  lister.mockReturnValueOnce(
    new Promise((res) => {
      rendre = res;
    }),
  );
  let refuser!: (raison: unknown) => void;
  lister.mockReturnValueOnce(
    new Promise((_, rej) => {
      refuser = rej;
    }),
  );
  for (const issue of [
    () => rendre([envoi("b", "en_attente")]),
    () => refuser(new TypeError()),
  ]) {
    const suivante = render(() => (
      <EcranEnvois
        acces={{ lister, decider: vi.fn(), annuler: vi.fn() }}
        rouvrir={vi.fn()}
      />
    ));
    suivante.unmount();
    issue();
    await attendre();
    expect(suivante.container.textContent).toBe("");
  }
  await vi.advanceTimersByTimeAsync(30000);
  expect(lister).toHaveBeenCalledTimes(3);
});

it("programme, annule ou rouvre un envoi en attente, et ne rouvre rien de parti", async () => {
  const echeance = Date.UTC(2026, 11, 12, 8, 0) / 1000;
  const programme = envoi("p", "en_attente", {
    echeance,
    fuseau: "Europe/Paris",
  });
  // Un envoi programmé déjà parti garde son fuseau, sans échéance : il ne se présente
  // plus comme programmé.
  const parti = envoi("q", "classe", { fuseau: "Europe/Paris" });
  const { lister, annuler, rouvrir, vue } = banc(
    [programme, parti],
    [programme],
    [programme],
    [programme],
    [programme],
  );
  await attendre();
  expect(vue.queryByRole("list", { name: t("pendingSends") })).not.toBeNull();
  const p = ligne(vue, "Objet p");
  p.getByText(t("scheduledShort"));
  expect(
    p.getByText(t("sendScheduledFor"), { exact: false }).textContent,
  ).toMatch(
    /^Envoi programmé pour le samedi 12 décembre 2026.*09:00 \(Europe\/Paris\)$/,
  );
  expect(ligne(vue, "Objet q").queryByRole("button")).toBeNull();
  // Annuler relit la liste ; Modifier annule puis rouvre le brouillon.
  fireEvent.click(p.getByRole("button", { name: t("cancelSend") }));
  await attendre();
  expect(annuler).toHaveBeenCalledExactlyOnceWith("p");
  expect(lister).toHaveBeenCalledTimes(2);
  expect(rouvrir).not.toHaveBeenCalled();
  fireEvent.click(p.getByRole("button", { name: t("editSend") }));
  await attendre();
  expect(rouvrir).toHaveBeenCalledExactlyOnceWith("brouillon-p");
  // Parti avant l’annulation, ou annulation indisponible : rien ne se rouvre.
  annuler.mockResolvedValueOnce({ id: "p", etat: "tentative" });
  fireEvent.click(p.getByRole("button", { name: t("editSend") }));
  await attendre();
  annuler.mockRejectedValueOnce(new TypeError("coupure"));
  fireEvent.click(p.getByRole("button", { name: t("editSend") }));
  await attendre();
  expect(rouvrir).toHaveBeenCalledTimes(1);
  expect(lister).toHaveBeenCalledTimes(5);
  expect(vue.queryByRole("alert")).toBeNull();
});

it("ne montre pas la section des envois en attente quand aucun n’attend", async () => {
  const { vue } = banc([envoi("a", "classe"), envoi("b", "annule")]);
  await attendre();
  expect(vue.queryByRole("list", { name: t("pendingSends") })).toBeNull();
  expect(vue.queryByRole("heading", { name: t("pendingSends") })).toBeNull();
  ligne(vue, "Objet b").getByText(t("sendCancelledShort"));
});
