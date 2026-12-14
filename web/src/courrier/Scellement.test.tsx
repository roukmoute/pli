import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { t } from "../i18n";
import type { CleGardee, Trousseau } from "../pgp/trousseau";
import type { Contenu } from "../sync/brouillons-api";
import type { OptionsEnvoi } from "../sync/envoi";
import type { Redaction } from "../sync/redaction";
import { CommandeScellee } from "./Scellement";

const dialogue = HTMLDialogElement.prototype;
const ouverture = Object.getOwnPropertyDescriptor(dialogue, "showModal");
beforeAll(() => {
  if (!ouverture)
    Object.defineProperty(dialogue, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
});
afterAll(() => {
  if (!ouverture) Reflect.deleteProperty(dialogue, "showModal");
});

const cle = (adresse: string): CleGardee => ({
  compte: 1,
  adresse,
  empreinte: adresse.toUpperCase(),
  armure: `ARMURE ${adresse}`,
});

function banc(options: {
  publiques?: readonly string[];
  privee?: boolean;
  objet?: string;
  reprises?: number;
  pieces?: readonly { id: string; etat: string }[];
  aSauver?: boolean;
  sansExpediteur?: boolean;
  identite?: string;
  raccourci?: boolean;
}) {
  const contenu: Contenu = {
    destinataires: {
      to: [{ address: "Bob@recette.test", name: null }],
      cc: [],
      bcc: [{ address: "carole@recette.test", name: null }],
    },
    objet: options.objet ?? "Plan",
    texte: "Le code est 4521.",
    html: "<p>Le code est 4521.</p>",
    format: "texte",
  };
  const envoyer = vi.fn(async (_options: OptionsEnvoi) => {});
  const [etat] = createSignal("pret");
  const redaction = {
    id: "brouillon",
    contenu: () => contenu,
    expediteur: () =>
      options.sansExpediteur
        ? undefined
        : { adresse: "alice@recette.test", nom: "" },
    liens: () => ({ origine: null, pieces: Array(options.reprises ?? 0) }),
    pieces: {
      liste: () =>
        (options.pieces ?? [{ id: "p1", etat: "complete" }]).map((p) => ({
          ...p,
          nom: `${p.id}.txt`,
          type: "text/plain",
          taille: 3,
          recu: 3,
        })),
    },
    enregistrer: vi.fn(async () => true),
    aSauver: () => options.aSauver === true,
    existe: () => true,
    envoi: {
      envoyer,
      etat,
      erreur: () => "",
      recu: () => undefined,
      renoncer: vi.fn(),
    },
  } as unknown as Redaction;
  const publiques = new Set(options.publiques ?? []);
  const trousseau = {
    publique: async (adresse: string) =>
      publiques.has(adresse) ? cle(adresse) : undefined,
    privee: vi.fn(async (adresse: string) =>
      options.privee === false ? undefined : cle(adresse),
    ),
  } as unknown as Trousseau;
  const moteur = {
    importerPrivee: vi.fn(async (_armure: string, phrase: string) => {
      if (phrase !== "bonne phrase") throw new Error("phrase fausse");
      return { empreinte: "A", adresses: ["alice@recette.test"], armure: "" };
    }),
    publiqueDe: vi.fn(async () => "PUBLIQUE alice"),
    sceller: vi.fn(
      async (_contenu: unknown, _options: unknown) => "ENTITE SCELLEE",
    ),
  };
  const lire = vi.fn(async (_brouillon: string, piece: string) =>
    new TextEncoder().encode(piece),
  );
  const vue = render(() => (
    <CommandeScellee
      redaction={redaction}
      identite={options.identite ?? "alice@recette.test"}
      trousseau={trousseau}
      charger={async () => moteur as never}
      lire={lire}
      raccourci={options.raccourci}
    />
  ));
  // Comme entre deux gestes dans le navigateur, le choix est vidé avant le clic suivant.
  const cocher = (nom: string) => {
    fireEvent.click(vue.getByRole("checkbox", { name: nom }));
    flush();
  };
  const cliquer = () =>
    fireEvent.click(vue.getByRole("button", { name: t("send") }));
  return {
    vue,
    envoyer,
    moteur,
    lire,
    cocher,
    cliquer,
    redaction,
    privee: trousseau.privee,
  };
}

async function phrase(vue: ReturnType<typeof render>, secret: string) {
  const fenetre = await vue.findByRole("dialog", {
    name: t("pgpPassphraseTitle"),
  });
  fireEvent.input(within(fenetre).getByLabelText(t("pgpPassphraseLabel")), {
    target: { value: secret },
  });
  fireEvent.click(
    within(fenetre).getByRole("button", { name: t("pgpPassphraseConfirm") }),
  );
}

it("envoie sans sceller tant qu’aucune option n’est cochée", async () => {
  const { envoyer, cliquer, moteur } = banc({});
  cliquer();
  await waitFor(() => expect(envoyer).toHaveBeenCalledWith({}));
  expect(moteur.sceller).not.toHaveBeenCalled();
});

it("scelle aussi la lettre envoyée par Ctrl ou Cmd + Entrée", async () => {
  const { envoyer, moteur, cocher } = banc({
    publiques: ["bob@recette.test", "carole@recette.test"],
    raccourci: true,
  });
  cocher(t("pgpEncrypt"));
  await waitFor(() =>
    expect(fireEvent.keyDown(window, { key: "Enter", metaKey: true })).toBe(
      false,
    ),
  );
  await waitFor(() => expect(envoyer).toHaveBeenCalledTimes(1));
  // Comme par le bouton : la lettre ne part que scellée, jamais en clair.
  expect(moteur.sceller).toHaveBeenCalledTimes(1);
  expect(envoyer).toHaveBeenCalledWith({ corpsPgp: "ENTITE SCELLEE" });
});

it("n’envoie rien au clavier sans le réglage du raccourci", async () => {
  const { envoyer, cocher } = banc({ publiques: ["bob@recette.test"] });
  cocher(t("pgpEncrypt"));
  await new Promise((suite) => setTimeout(suite));
  expect(fireEvent.keyDown(window, { key: "Enter", ctrlKey: true })).toBe(true);
  await new Promise((suite) => setTimeout(suite));
  expect(envoyer).not.toHaveBeenCalled();
});

it("chiffre pour chaque destinataire et pour soi, signe après la bonne phrase, et n’envoie que l’entité", async () => {
  const { vue, envoyer, moteur, lire, cocher, cliquer, redaction } = banc({
    publiques: ["bob@recette.test", "carole@recette.test"],
  });
  cocher(t("pgpSign"));
  cocher(t("pgpEncrypt"));
  cliquer();
  // La première demande de phrase n’annonce pas d’erreur, et le scellement s’annonce.
  const premiere = await vue.findByRole("dialog", {
    name: t("pgpPassphraseTitle"),
  });
  expect(within(premiere).queryByRole("alert")).toBeNull();
  vue.getByText(t("pgpSealing"));
  await phrase(vue, "fausse");
  // Une phrase fausse redemande, sans rien sceller.
  await within(
    await vue.findByRole("dialog", { name: t("pgpPassphraseTitle") }),
  ).findByRole("alert");
  expect(moteur.sceller).not.toHaveBeenCalled();
  await phrase(vue, "bonne phrase");
  await waitFor(() => expect(envoyer).toHaveBeenCalledTimes(1));
  expect(redaction.enregistrer).toHaveBeenCalled();
  expect(lire).toHaveBeenCalledWith("brouillon", "p1");
  expect(moteur.sceller).toHaveBeenCalledWith(
    {
      texte: "Le code est 4521.",
      html: "",
      pieces: [
        {
          nom: "p1.txt",
          type: "text/plain",
          octets: new TextEncoder().encode("p1"),
        },
      ],
    },
    {
      signer: { armure: "ARMURE alice@recette.test", phrase: "bonne phrase" },
      pour: [
        "ARMURE bob@recette.test",
        "ARMURE carole@recette.test",
        "PUBLIQUE alice",
      ],
    },
  );
  expect(envoyer).toHaveBeenCalledWith({ corpsPgp: "ENTITE SCELLEE" });
});

it("nomme les adresses sans clé et n’envoie rien sans décision explicite", async () => {
  const { vue, envoyer, moteur, cocher, cliquer } = banc({
    publiques: ["bob@recette.test"],
  });
  cocher(t("pgpEncrypt"));
  cliquer();
  let fenetre = await vue.findByRole("dialog", {
    name: t("pgpMissingKeysTitle"),
  });
  expect(
    within(fenetre)
      .getAllByRole("listitem")
      .map((l) => l.textContent),
  ).toEqual(["carole@recette.test"]);
  fireEvent.click(
    within(fenetre).getByRole("button", { name: t("continueWriting") }),
  );
  await waitFor(() => expect(fenetre.isConnected).toBe(false));
  // Le scellement s’achève sans rien envoyer, pas même en clair.
  await waitFor(() => expect(vue.queryByText(t("pgpSealing"))).toBeNull());
  expect(envoyer).not.toHaveBeenCalled();
  // Décidé en clair, l’envoi sans signature redevient ordinaire.
  cliquer();
  fenetre = await vue.findByRole("dialog", { name: t("pgpMissingKeysTitle") });
  fireEvent.click(
    within(fenetre).getByRole("button", { name: t("pgpSendClear") }),
  );
  await waitFor(() => expect(envoyer).toHaveBeenCalledWith({}));
  expect(moteur.sceller).not.toHaveBeenCalled();
});

it("signe seulement quand la personne choisit d’envoyer sans chiffrer", async () => {
  const { vue, envoyer, moteur, cocher, cliquer } = banc({});
  cocher(t("pgpSign"));
  cocher(t("pgpEncrypt"));
  cliquer();
  fireEvent.click(
    await within(
      await vue.findByRole("dialog", { name: t("pgpMissingKeysTitle") }),
    ).findByRole("button", { name: t("pgpSendClear") }),
  );
  await phrase(vue, "bonne phrase");
  await waitFor(() => expect(envoyer).toHaveBeenCalledTimes(1));
  expect(moteur.sceller.mock.calls[0][1]).toEqual({
    signer: { armure: "ARMURE alice@recette.test", phrase: "bonne phrase" },
    pour: [],
  });
});

it("explique ce qui empêche de sceller, sans rien envoyer", async () => {
  for (const [options, message] of [
    [{ privee: false }, t("pgpNoPrivateKey")],
    [{ reprises: 1 }, t("pgpReusedParts")],
    [{ pieces: [{ id: "p1", etat: "transfert" }] }, t("sendAttachments")],
    [{ aSauver: true }, t("sendSaveError")],
  ] as const) {
    const { vue, envoyer, cocher, cliquer } = banc(options);
    cocher(t("pgpSign"));
    cliquer();
    expect((await vue.findByRole("alert")).textContent).toBe(message);
    expect(envoyer).not.toHaveBeenCalled();
    vue.unmount();
  }
});

it("laisse confirmer un objet vide avant de sceller, et dit un échec du scellement", async () => {
  const vide = banc({ objet: " " });
  vide.cocher(t("pgpSign"));
  vide.cliquer();
  await waitFor(() => expect(vide.envoyer).toHaveBeenCalledWith({}));
  expect(vide.moteur.sceller).not.toHaveBeenCalled();
  vide.vue.unmount();
  const panne = banc({});
  panne.moteur.sceller.mockRejectedValueOnce(new Error("panne"));
  panne.cocher(t("pgpSign"));
  panne.cliquer();
  await phrase(panne.vue, "bonne phrase");
  expect((await panne.vue.findByRole("alert")).textContent).toBe(
    t("pgpSealFailed"),
  );
  expect(panne.envoyer).not.toHaveBeenCalled();
  expect(panne.vue.queryByText(t("pgpSealing"))).toBeNull();
});

it("chiffre sans demander de phrase quand la lettre n’est pas signée", async () => {
  const { vue, envoyer, moteur, cocher, cliquer } = banc({
    publiques: ["bob@recette.test", "carole@recette.test"],
  });
  cocher(t("pgpEncrypt"));
  cliquer();
  await waitFor(() =>
    expect(envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ corpsPgp: "ENTITE SCELLEE" }),
    ),
  );
  expect(moteur.importerPrivee).not.toHaveBeenCalled();
  expect(vue.queryByRole("dialog")).toBeNull();
});

it("scelle avec l’identité de la commande tant que la rédaction n’a pas d’expéditeur", async () => {
  const { envoyer, privee, cocher, cliquer } = banc({
    publiques: ["bob@recette.test", "carole@recette.test"],
    sansExpediteur: true,
    identite: "Secours@recette.test",
  });
  cocher(t("pgpEncrypt"));
  cliquer();
  await waitFor(() => expect(envoyer).toHaveBeenCalled());
  expect(privee).toHaveBeenCalledWith("secours@recette.test");
});
