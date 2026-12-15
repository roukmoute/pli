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
    repondre: vi.fn(async (message: string, debut, fin) =>
      issue({
        ...sansReponse,
        reponse: { nom: "Absence (Pli)", message, debut, fin },
      }),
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
  const vue = render(() => <EcranAbsence absence={a} redirection={r} />);
  const reponse = () =>
    within(vue.getByRole("region", { name: "Réponse d’absence" }));
  const transfert = () =>
    within(vue.getByRole("region", { name: "Redirection" }));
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

it("active une réponse datée dans le fuseau choisi, puis l’arrête", async () => {
  choisirAffichage({ fuseau: "Europe/Paris", format: "24h" });
  const { a, reponse } = ecran();
  await waitFor(() =>
    expect(
      reponse().getByText("Aucune réponse d’absence n’est active."),
    ).toBeTruthy(),
  );
  fireEvent.input(reponse().getByLabelText("Message envoyé en réponse"), {
    target: { value: "Je reviens lundi." },
  });
  borne(reponse(), "Début", "2027-01-04", "09:00");
  borne(reponse(), "Fin", "2027-01-08", "18:00");
  fireEvent.click(
    reponse().getByRole("button", { name: "Activer la réponse" }),
  );
  const debut = instantDe("2027-01-04", "09:00", "Europe/Paris");
  const fin = instantDe("2027-01-08", "18:00", "Europe/Paris");
  expect(a.repondre).toHaveBeenCalledWith("Je reviens lundi.", debut, fin);
  const periode = await reponse().findByText(/^Du 4 janvier 2027/);
  expect(periode.textContent).toContain("au 8 janvier 2027");
  expect(periode.textContent).toContain("(heure de Europe/Paris)");
  expect(reponse().getByText("Absence (Pli)")).toBeTruthy();
  expect(
    reponse().getByRole("button", { name: "Mettre à jour la réponse" }),
  ).toBeTruthy();
  fireEvent.click(
    reponse().getByRole("button", { name: "Arrêter la réponse" }),
  );
  expect(a.arreter).toHaveBeenCalledTimes(1);
  await reponse().findByText("Aucune réponse d’absence n’est active.");
});

it("écrit la période relue dans le fuseau choisi et la reprend dans le formulaire", async () => {
  choisirAffichage({ fuseau: "Europe/Paris", format: "24h" });
  const debut = instantDe("2027-01-04", "09:00", "Europe/Paris");
  const { reponse } = ecran({
    lire: async () =>
      issue({
        ...sansReponse,
        reponse: { nom: "Congés", message: "En congés.", debut, fin: null },
      }),
  });
  const periode = await reponse().findByText(/^À partir du 4 janvier 2027/);
  expect(periode.textContent).toContain("09:00 (heure de Europe/Paris)");
  const champ = (nom: "Début" | "Fin", libelle: string) =>
    within(reponse().getByRole("group", { name: nom })).getByLabelText(
      libelle,
    ) as HTMLInputElement;
  expect([champ("Début", "Date").value, champ("Début", "Heure").value]).toEqual(
    ["2027-01-04", "09:00"],
  );
  expect(champ("Fin", "Date").value).toBe("");
  expect(
    (
      reponse().getByLabelText(
        "Message envoyé en réponse",
      ) as HTMLTextAreaElement
    ).value,
  ).toBe("En congés.");
  // Un autre fuseau réécrit la période et le formulaire.
  fireEvent.change(reponse().getByLabelText("Fuseau horaire"), {
    target: { value: "America/New_York" },
  });
  await waitFor(() =>
    expect(periode.textContent).toContain("03:00 (heure de America/New_York)"),
  );
  expect(champ("Début", "Heure").value).toBe("03:00");
});

it("écrit une période ouverte d’un côté ou de l’autre, ou sans limite", async () => {
  choisirAffichage({ fuseau: "UTC", format: "24h" });
  const fin = instantDe("2027-02-01", "12:00", "UTC");
  const { reponse } = ecran({
    lire: async () =>
      issue({
        ...sansReponse,
        reponse: { nom: "Pli", message: "Absent.", debut: null, fin },
      }),
    repondre: async (message: string) =>
      issue({
        ...sansReponse,
        reponse: { nom: "Pli", message, debut: null, fin: null },
      }),
  });
  const periode = await reponse().findByText(/^Jusqu’au 1 février 2027/);
  expect(periode.textContent).toContain("(heure de UTC)");
  fireEvent.input(
    within(reponse().getByRole("group", { name: "Fin" })).getByLabelText(
      "Date",
    ),
    {
      target: { value: "" },
    },
  );
  fireEvent.click(
    reponse().getByRole("button", { name: "Mettre à jour la réponse" }),
  );
  const sansLimite = await reponse().findByText("Sans limite de durée");
  expect(sansLimite.textContent).not.toContain("heure de");
});

it("part de minuit pour une date sans heure, et refuse une fin avant le début", async () => {
  choisirAffichage({ fuseau: "UTC", format: "24h" });
  const { a, reponse } = ecran();
  await reponse().findByText("Aucune réponse d’absence n’est active.");
  fireEvent.input(reponse().getByLabelText("Message envoyé en réponse"), {
    target: { value: "Absent." },
  });
  borne(reponse(), "Début", "2027-01-08", "09:00");
  borne(reponse(), "Fin", "2027-01-08", "09:00");
  fireEvent.click(
    reponse().getByRole("button", { name: "Activer la réponse" }),
  );
  expect((await reponse().findByRole("alert")).textContent).toBe(
    "La fin doit suivre le début.",
  );
  expect(a.repondre).not.toHaveBeenCalled();
  // Corriger la saisie efface l’alerte.
  borne(reponse(), "Fin", "2027-01-09", "");
  await waitFor(() => expect(reponse().queryByRole("alert")).toBeNull());
  fireEvent.click(
    reponse().getByRole("button", { name: "Activer la réponse" }),
  );
  expect(a.repondre).toHaveBeenCalledWith(
    "Absent.",
    instantDe("2027-01-08", "09:00", "UTC"),
    instantDe("2027-01-09", "00:00", "UTC"),
  );
});

it("redirige vers plusieurs adresses sans copie, puis arrête", async () => {
  const { r, transfert } = ecran();
  await transfert().findByText(
    "Le courrier reçu n’est redirigé vers aucune adresse.",
  );
  fireEvent.input(
    transfert().getByLabelText(
      "Adresses de destination, séparées par des virgules",
    ),
    { target: { value: "bob@exemple.test, carole@exemple.test" } },
  );
  const copie = transfert().getByLabelText(
    "Garder une copie dans cette boîte",
  ) as HTMLInputElement;
  expect(copie.checked).toBe(true);
  fireEvent.click(copie);
  fireEvent.click(transfert().getByRole("button", { name: "Rediriger" }));
  expect(r.rediriger).toHaveBeenCalledWith(
    ["bob@exemple.test", "carole@exemple.test"],
    false,
  );
  await transfert().findByText(
    "Aucune copie ne reste dans cette boîte : le courrier transféré en est effacé.",
  );
  expect(
    transfert()
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["bob@exemple.test", "carole@exemple.test"]);
  fireEvent.click(
    transfert().getByRole("button", { name: "Arrêter la redirection" }),
  );
  expect(r.arreter).toHaveBeenCalledTimes(1);
  await transfert().findByText(
    "Le courrier reçu n’est redirigé vers aucune adresse.",
  );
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
  await transfert().findByText("Une copie reste dans cette boîte.");
  const champ = transfert().getByLabelText(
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
  await transfert().findByText(
    "Aucune copie ne reste dans cette boîte : le courrier transféré en est effacé.",
  );
  const copie = transfert().getByLabelText(
    "Garder une copie dans cette boîte",
  ) as HTMLInputElement;
  expect(copie.checked).toBe(false);
});

it("montre le fuseau choisi dans la liste des fuseaux", async () => {
  choisirAffichage({ fuseau: "America/New_York", format: "24h" });
  const { reponse } = ecran();
  const liste = (await reponse().findByLabelText(
    "Fuseau horaire",
  )) as HTMLSelectElement;
  expect(liste.value).toBe("America/New_York");
});

it("désactive l’envoi tant que l’hébergeur n’a pas répondu", async () => {
  let repondre!: (issue: Issue<EtatAbsence>) => void;
  const attente = new Promise<Issue<EtatAbsence>>((resoudre) => {
    repondre = resoudre;
  });
  const { reponse } = ecran({ repondre: () => attente });
  fireEvent.input(
    await reponse().findByLabelText("Message envoyé en réponse"),
    { target: { value: "Je reviens lundi." } },
  );
  const bouton = reponse().getByRole("button", {
    name: "Activer la réponse",
  }) as HTMLButtonElement;
  fireEvent.click(bouton);
  await waitFor(() => expect(bouton.disabled).toBe(true));
  repondre(issue(sansReponse));
  await waitFor(() => expect(bouton.disabled).toBe(false));
});

it("un droit manquant nomme son réglage et laisse l’autre fonction libre", async () => {
  const { r, reponse, transfert } = ecran(
    { repondre: async () => issue(sansReponse, droitManquant) },
    { arreter: async () => issue(sansRedirection, droitManquant) },
  );
  await reponse().findByText("Aucune réponse d’absence n’est active.");
  fireEvent.input(reponse().getByLabelText("Message envoyé en réponse"), {
    target: { value: "Absent." },
  });
  fireEvent.click(
    reponse().getByRole("button", { name: "Activer la réponse" }),
  );
  const alerte = await reponse().findByRole("alert");
  expect(alerte.textContent).toContain("« Gérer les répondeurs »");
  // Le réglage chez Infomaniak demande le même droit : aucun lien n’y mène.
  expect(within(alerte).queryByRole("link")).toBeNull();
  fireEvent.input(
    transfert().getByLabelText(
      "Adresses de destination, séparées par des virgules",
    ),
    { target: { value: "bob@exemple.test" } },
  );
  fireEvent.click(transfert().getByRole("button", { name: "Rediriger" }));
  await transfert().findByText("Une copie reste dans cette boîte.");
  expect(transfert().queryByRole("alert")).toBeNull();
  expect(r.rediriger).toHaveBeenCalledWith(["bob@exemple.test"], true);
  fireEvent.click(
    transfert().getByRole("button", { name: "Arrêter la redirection" }),
  );
  expect((await transfert().findByRole("alert")).textContent).toContain(
    "« Gérer les redirections »",
  );
});

it("sans jeton, propose de le confier ou de faire le réglage chez Infomaniak", async () => {
  const sans = { acces: false, relu: false };
  const { reponse, transfert } = ecran(
    { lire: async () => issue({ ...sans, reponse: null }) },
    { lire: async () => issue({ ...sans, redirection: null }) },
  );
  for (const section of [reponse, transfert]) {
    await section().findByText(/^Aucun jeton d’API Infomaniak n’est confié/);
    expect(
      section()
        .getByRole("link", { name: "Confier un jeton d’API" })
        .getAttribute("href"),
    ).toBe("/regles");
    expect(
      section()
        .getByRole("link", { name: "Régler chez Infomaniak" })
        .getAttribute("href"),
    ).toBe(REGLAGES_INFOMANIAK);
    expect(section().queryByRole("form")).toBeNull();
  }
});

it("un jeton refusé propose aussi de faire le réglage chez Infomaniak", async () => {
  const { reponse } = ecran({
    lire: async () =>
      issue(
        { acces: true, relu: false, reponse: null },
        { code: "jeton_refuse", message: "Jeton refusé." },
      ),
  });
  const alerte = await reponse().findByRole("alert");
  expect(alerte.textContent).toContain("Infomaniak refuse le jeton d’API");
  expect(
    within(alerte).getByRole("link", { name: "Régler chez Infomaniak" }),
  ).toBeTruthy();
  expect(
    reponse().getByText("Infomaniak n’a pas pu relire ce réglage."),
  ).toBeTruthy();
});

it("une panne ne touche que sa fonction", async () => {
  const { reponse, transfert } = ecran({
    lire: async () => {
      throw new TypeError("réseau coupé");
    },
  });
  expect((await reponse().findByRole("alert")).textContent).toBe(
    "Ce réglage est indisponible. Réessayez dans un instant.",
  );
  expect(reponse().queryByRole("status")).toBeNull();
  await transfert().findByText(
    "Le courrier reçu n’est redirigé vers aucune adresse.",
  );
  expect(transfert().queryByRole("alert")).toBeNull();
});

it("dit que la lecture est en cours", () => {
  const { reponse } = ecran({ lire: () => new Promise(() => {}) });
  expect(reponse().getByRole("status").textContent).toBe(
    "Lecture du réglage chez Infomaniak…",
  );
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
      "autoReplyRightMissing",
    ),
  ).toBe(
    "Infomaniak limite le nombre de requêtes : réessayez dans une minute.",
  );
  expect(
    explication(
      { code: "requete_invalide", message: "Texte manquant." },
      "autoReplyRightMissing",
    ),
  ).toBe("Texte manquant.");
});
