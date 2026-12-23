import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { choisirAffichage } from "../i18n/dates";
import type {
  AccesAbsence,
  AccesRedirection,
  EtatAbsence,
  EtatRedirection,
  Issue,
  Refus,
  ReponseAbsence,
} from "../sync/absence";
import { instantDe } from "../sync/fuseaux";
import EcranAbsence, {
  adressesSaisies,
  explication,
  REGLAGES_INFOMANIAK,
} from "./Absence";

afterEach(() => {
  choisirAffichage({ format: "24h" });
});

const sansReponse: EtatAbsence = { acces: true, relu: true, reponse: null };
const sansRedirection: EtatRedirection = {
  acces: true,
  relu: true,
  redirection: null,
};
const issue = <E,>(etat: E, refus: Refus | null = null): Issue<E> => ({
  etat,
  refus,
});
const droitManquant: Refus = {
  code: "droit_manquant",
  message: "Droit manquant.",
};

function ecran(
  absence: Partial<AccesAbsence> = {},
  redirection: Partial<AccesRedirection> = {},
) {
  const a: AccesAbsence = {
    lire: vi.fn(async () => issue(sansReponse)),
    repondre: vi.fn(async (reponse: ReponseAbsence) =>
      issue({ ...sansReponse, reponse }),
    ),
    arreter: vi.fn(async () => issue(sansReponse)),
    ...absence,
  };
  const r: AccesRedirection = {
    lire: vi.fn(async () => issue(sansRedirection)),
    rediriger: vi.fn(async (adresses: string[], garder: boolean) =>
      issue({
        ...sansRedirection,
        redirection: { adresses, garder_copie: garder },
      }),
    ),
    arreter: vi.fn(async () => issue(sansRedirection)),
    ...redirection,
  };
  const comptes = async () => ({
    gestion: true,
    boites: [
      { id: 1, adresse: "alice@recette.test" },
      { id: 2, adresse: "bob@recette.test" },
    ],
  });
  const vue = render(() => (
    <EcranAbsence absence={a} redirection={r} comptes={comptes} />
  ));
  const reponse = async () =>
    within(await vue.findByRole("region", { name: "alice@recette.test" }));
  const transfert = async () => {
    fireEvent.click(vue.getByText("Redirection"));
    return within(await vue.findByRole("region", { name: "Redirection" }));
  };
  return { vue, a, r, reponse, transfert };
}

/** Saisit une borne de la période : sa date et son heure. */
function borne(
  section: ReturnType<typeof within>,
  nom: "Début" | "Fin",
  date: string,
  heure: string,
) {
  const groupe = within(section.getByRole("group", { name: nom }));
  fireEvent.input(groupe.getByLabelText("Date"), { target: { value: date } });
  fireEvent.input(groupe.getByLabelText("Heure"), {
    target: { value: heure },
  });
}

it("active uniquement la boîte choisie, change les destinataires puis arrête", async () => {
  const { a, r, vue } = ecran();
  const bob = within(
    await vue.findByRole("region", { name: "bob@recette.test" }),
  );
  const alice = within(vue.getByRole("region", { name: "alice@recette.test" }));
  expect(r.lire).not.toHaveBeenCalled();
  expect(bob.queryByRole("radio")).toBeNull();
  expect(a.lire).toHaveBeenCalledWith(2);
  fireEvent.click(await bob.findByRole("switch"));
  expect(a.repondre).toHaveBeenCalledWith(
    {
      active: true,
      nouveaux: false,
      message: expect.stringMatching(/^Je suis absent/),
      debut: null,
      fin: null,
    },
    2,
  );
  const connus = await bob.findByLabelText(/Uniquement les expéditeurs/);
  expect((connus as HTMLInputElement).checked).toBe(true);
  expect(alice.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(bob.getByLabelText(/les nouveaux en attente/));
  await waitFor(() =>
    expect(a.repondre).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: true, nouveaux: true }),
      2,
    ),
  );
  await waitFor(() =>
    expect((bob.getByRole("switch") as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(bob.getByRole("switch"));
  await waitFor(() => expect(bob.queryByRole("radio")).toBeNull());
  expect(a.arreter).toHaveBeenCalledWith(2);
  expect(vue.queryByText(/Infomaniak/)).toBeNull();
});

it("enregistre une réponse datée sans l’activer et respecte Annuler", async () => {
  choisirAffichage({ fuseau: "Europe/Paris", format: "24h" });
  const { a, reponse } = ecran();
  const b = await reponse();
  fireEvent.click(await b.findByText("Modifier la réponse"));
  const champ = await b.findByLabelText("Message envoyé en réponse");
  fireEvent.input(champ, { target: { value: "  " } });
  fireEvent.click(await b.findByText("Enregistrer la réponse"));
  expect((await b.findByRole("alert")).textContent).toContain("Écrivez");
  fireEvent.input(champ, { target: { value: "Je reviens lundi." } });
  fireEvent.click(b.getByText("Période, facultative"));
  borne(b, "Début", "2027-01-04", "09:00");
  borne(b, "Fin", "2027-01-08", "18:00");
  fireEvent.click(await b.findByText("Enregistrer la réponse"));
  const debut = instantDe("2027-01-04", "09:00", "Europe/Paris");
  const fin = instantDe("2027-01-08", "18:00", "Europe/Paris");
  expect(a.repondre).toHaveBeenCalledWith(
    {
      message: "Je reviens lundi.",
      debut,
      fin,
      active: false,
      nouveaux: false,
    },
    1,
  );
  expect((await b.findByText(/^Du 4 janvier 2027/)).textContent).toContain(
    "au 8 janvier 2027",
  );
  fireEvent.click(b.getByText("Modifier la réponse"));
  fireEvent.input(await b.findByLabelText("Message envoyé en réponse"), {
    target: { value: "Abandonné" },
  });
  fireEvent.click(b.getByText("Annuler"));
  await b.findByText("Je reviens lundi.");
  expect(a.repondre).toHaveBeenCalledTimes(1);
});

it("une erreur laisse l’éditeur ouvert et le réglage intact", async () => {
  const { reponse } = ecran({
    repondre: async () => {
      throw new Error();
    },
  });
  const b = await reponse();
  fireEvent.click(await b.findByText("Modifier la réponse"));
  fireEvent.click(await b.findByText("Enregistrer la réponse"));
  await b.findByRole("alert");
  expect(b.getByRole("textbox")).toBeTruthy();
  expect((b.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
});

it("propose de réessayer la lecture d’une boîte", async () => {
  const lire = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue(issue(sansReponse));
  const { reponse } = ecran({ lire });
  const b = await reponse();
  fireEvent.click(await b.findByText("Réessayer"));
  await b.findByRole("switch");
  expect(b.queryByRole("alert")).toBeNull();
});
it("écrit la période relue dans le fuseau choisi et la reprend dans le formulaire", async () => {
  choisirAffichage({ fuseau: "Europe/Paris", format: "24h" });
  const debut = instantDe("2027-01-04", "09:00", "Europe/Paris");
  const { reponse } = ecran({
    lire: async () =>
      issue({
        ...sansReponse,
        reponse: {
          active: true,
          nouveaux: false,
          message: "En congés.",
          debut,
          fin: null,
        },
      }),
  });
  const section = await reponse();
  const periode = await section.findByText(/^À partir du 4 janvier 2027/);
  expect(periode.textContent).toContain("09:00 (heure de Europe/Paris)");
  fireEvent.click(section.getByText("Modifier la réponse"));
  await section.findByRole("group", { name: "Début" });
  expect(
    section.getByText("Période, facultative").closest("details")?.open,
  ).toBe(true);
  const champ = (nom: "Début" | "Fin", libelle: string) =>
    within(section.getByRole("group", { name: nom })).getByLabelText(
      libelle,
    ) as HTMLInputElement;
  expect([champ("Début", "Date").value, champ("Début", "Heure").value]).toEqual(
    ["2027-01-04", "09:00"],
  );
  expect(champ("Fin", "Date").value).toBe("");
  expect(
    (section.getByLabelText("Message envoyé en réponse") as HTMLTextAreaElement)
      .value,
  ).toBe("En congés.");
  // Un autre fuseau réécrit la période et le formulaire.
  fireEvent.change(section.getByLabelText("Fuseau horaire"), {
    target: { value: "America/New_York" },
  });
  await waitFor(() => expect(champ("Début", "Heure").value).toBe("03:00"));
  fireEvent.click(section.getByText("Annuler"));
  expect((await section.findByText(/^À partir du/)).textContent).toContain(
    "03:00 (heure de America/New_York)",
  );
});
it("part de minuit pour une date sans heure, et refuse une fin avant le début", async () => {
  choisirAffichage({ fuseau: "UTC", format: "24h" });
  const { a, reponse } = ecran();
  const section = await reponse();
  fireEvent.click(await section.findByText("Modifier la réponse"));
  fireEvent.click(await section.findByText("Période, facultative"));
  fireEvent.input(section.getByLabelText("Message envoyé en réponse"), {
    target: { value: "Absent." },
  });
  borne(section, "Début", "2027-01-08", "09:00");
  borne(section, "Fin", "2027-01-08", "09:00");
  fireEvent.click(
    section.getByRole("button", { name: "Enregistrer la réponse" }),
  );
  expect((await section.findByRole("alert")).textContent).toBe(
    "La fin doit suivre le début.",
  );
  expect(a.repondre).not.toHaveBeenCalled();
  // Corriger la saisie efface l’alerte.
  borne(section, "Fin", "2027-01-09", "");
  await waitFor(() => expect(section.queryByRole("alert")).toBeNull());
  fireEvent.click(
    section.getByRole("button", { name: "Enregistrer la réponse" }),
  );
  expect(a.repondre).toHaveBeenCalledWith(
    {
      message: "Absent.",
      active: false,
      nouveaux: false,
      debut: instantDe("2027-01-08", "09:00", "UTC"),
      fin: instantDe("2027-01-09", "00:00", "UTC"),
    },
    1,
  );
});
it("redirige vers plusieurs adresses sans copie, puis arrête", async () => {
  const { r, transfert } = ecran();
  const zone = await transfert();
  await zone.findByText("Le courrier reçu n’est redirigé vers aucune adresse.");
  fireEvent.input(
    zone.getByLabelText("Adresses de destination, séparées par des virgules"),
    { target: { value: "bob@exemple.test, carole@exemple.test" } },
  );
  const copie = zone.getByLabelText(
    "Garder une copie dans cette boîte",
  ) as HTMLInputElement;
  expect(copie.checked).toBe(true);
  fireEvent.click(copie);
  fireEvent.click(zone.getByRole("button", { name: "Rediriger" }));
  expect(r.rediriger).toHaveBeenCalledWith(
    ["bob@exemple.test", "carole@exemple.test"],
    false,
  );
  await zone.findByText(
    "Aucune copie ne reste dans cette boîte : le courrier transféré en est effacé.",
  );
  expect(zone.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "bob@exemple.test",
    "carole@exemple.test",
  ]);
  fireEvent.click(zone.getByRole("button", { name: "Arrêter la redirection" }));
  expect(r.arreter).toHaveBeenCalledTimes(1);
  await zone.findByText("Le courrier reçu n’est redirigé vers aucune adresse.");
});

it("reprend la redirection relue dans le formulaire", async () => {
  const { transfert } = ecran(
    {},
    {
      lire: async () =>
        issue({
          ...sansRedirection,
          redirection: { adresses: ["bob@exemple.test"], garder_copie: true },
        }),
    },
  );
  const zone = await transfert();
  await zone.findByText("Une copie reste dans cette boîte.");
  const champ = zone.getByLabelText(
    "Adresses de destination, séparées par des virgules",
  ) as HTMLInputElement;
  expect(champ.value).toBe("bob@exemple.test");
});

it("reprend une redirection sans copie avec sa case décochée", async () => {
  const { transfert } = ecran(
    {},
    {
      lire: async () =>
        issue({
          ...sansRedirection,
          redirection: { adresses: ["bob@exemple.test"], garder_copie: false },
        }),
    },
  );
  const zone = await transfert();
  await zone.findByText(
    "Aucune copie ne reste dans cette boîte : le courrier transféré en est effacé.",
  );
  const copie = zone.getByLabelText(
    "Garder une copie dans cette boîte",
  ) as HTMLInputElement;
  expect(copie.checked).toBe(false);
});

it("un refus de redirection ne gêne pas le répondeur", async () => {
  const { reponse, transfert } = ecran(
    {},
    { lire: async () => issue(sansRedirection, droitManquant) },
  );
  const b = await reponse();
  fireEvent.click(await b.findByRole("switch"));
  const cible = await transfert();
  expect((await cible.findByRole("alert")).textContent).toContain(
    "Gérer les redirections",
  );
  expect(b.queryByRole("alert")).toBeNull();
  expect(b.getByRole("switch").getAttribute("aria-checked")).toBe("true");
});

it("seule la redirection demande le jeton du fournisseur", async () => {
  const { transfert } = ecran(
    {},
    {
      lire: async () => issue({ acces: false, relu: false, redirection: null }),
    },
  );
  const t = await transfert();
  expect(
    (
      await t.findByRole("link", { name: "Confier un jeton d’API" })
    ).getAttribute("href"),
  ).toBe("/regles");
  expect(
    t
      .getByRole("link", { name: "Régler chez Infomaniak" })
      .getAttribute("href"),
  ).toBe(REGLAGES_INFOMANIAK);
  expect(t.queryByRole("form")).toBeNull();
});

it("lit les adresses séparées par des virgules, des points-virgules ou des blancs", () => {
  expect(adressesSaisies(" a@x.test, b@x.test;c@x.test\nd@x.test ,, ")).toEqual(
    ["a@x.test", "b@x.test", "c@x.test", "d@x.test"],
  );
  expect(adressesSaisies("  ")).toEqual([]);
});

it("explique un refus par son code, sinon par le message du serveur", () => {
  expect(
    explication(
      { code: "cadence_depassee", message: "x" },
      "forwardingRightMissing",
    ),
  ).toBe(
    "Infomaniak limite le nombre de requêtes : réessayez dans une minute.",
  );
  expect(
    explication(
      { code: "requete_invalide", message: "Texte manquant." },
      "forwardingRightMissing",
    ),
  ).toBe("Texte manquant.");
});

it("attend le chargement avant de montrer une panne de boîte ou de redirection", async () => {
  const { reponse, transfert } = ecran(
    { lire: () => new Promise(() => {}) },
    { lire: () => new Promise(() => {}) },
  );
  for (const section of [await reponse(), await transfert()]) {
    expect((await section.findByRole("status")).textContent).toBe(
      "Lecture des réglages…",
    );
    expect(section.queryByRole("alert")).toBeNull();
  }
});

it("relit la liste des boîtes après une erreur", async () => {
  const comptes = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue({ gestion: true, boites: [] });
  const vue = render(() => <EcranAbsence comptes={comptes} />);
  expect(vue.queryByRole("alert")).toBeNull();
  fireEvent.click(await vue.findByText("Réessayer"));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  expect(comptes).toHaveBeenCalledTimes(2);
});

it("la période est repliée sans date et s’ouvre si seule la fin est définie", async () => {
  choisirAffichage({ fuseau: "UTC", format: "24h" });
  const { vue, reponse } = ecran({
    lire: async (id) =>
      issue({
        ...sansReponse,
        reponse: {
          active: true,
          nouveaux: false,
          message: "Bonjour",
          debut: null,
          fin: id === 2 ? instantDe("2027-01-08", "09:00", "UTC") : null,
        },
      }),
  });
  const a = await reponse();
  const b = within(
    await vue.findByRole("region", { name: "bob@recette.test" }),
  );
  await b.findByText(/^Jusqu’au/);
  expect(a.queryByText("Sans limite de durée")).toBeNull();
  for (const section of [a, b]) {
    fireEvent.click(await section.findByText("Modifier la réponse"));
    const dates = await section.findByText("Période, facultative");
    expect(dates.closest("details")?.open).toBe(section === b);
    expect(
      (
        section.getByRole("group", {
          name: "Qui doit recevoir cette réponse ?",
        }) as HTMLFieldSetElement
      ).disabled,
    ).toBe(true);
    if (section === b) {
      const zone = section.getByLabelText(
        "Fuseau horaire",
      ) as HTMLSelectElement;
      expect(zone.value).toBe("UTC");
      fireEvent.change(zone, { target: { value: "Europe/Paris" } });
      expect(zone.value).toBe("Europe/Paris");
      fireEvent.change(zone, { target: { value: "UTC" } });
      expect(zone.value).toBe("UTC");
    }
  }
});

it("confirme le choix restrictif pendant la requête et le rétablit après une panne", async () => {
  let refuser!: (e: Error) => void;
  const { reponse } = ecran({
    lire: async () =>
      issue({
        ...sansReponse,
        reponse: {
          active: true,
          nouveaux: true,
          message: "Bonjour",
          debut: null,
          fin: null,
        },
      }),
    repondre: () =>
      new Promise((_, rejeter) => {
        refuser = rejeter;
      }),
  });
  const a = await reponse();
  const connus = (await a.findByLabelText(
    /Uniquement les expéditeurs/,
  )) as HTMLInputElement;
  fireEvent.click(connus);
  const bouton = a.getByRole("switch") as HTMLButtonElement;
  await waitFor(() => expect(bouton.disabled).toBe(true));
  expect(connus.checked).toBe(true);
  refuser(new Error());
  await a.findByRole("alert");
  expect(bouton.disabled).toBe(false);
  expect(connus.checked).toBe(false);
});
