import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { t } from "../i18n";
import type { EtatSignature } from "../pgp";
import type { CleGardee, Trousseau } from "../pgp/trousseau";
import type { Contenu, Entete } from "../sync/lecture";
import LettreDechiffree, { htmlDe } from "./LettreDechiffree";
import {
  EtatSignaturePgp,
  LettrePgp,
  ouvrirLettre,
  verifierSignature,
} from "./LettrePgp";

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

const MESSAGE: Entete = {
  id: "1-1-7",
  nom: "Bob",
  adresse: "Bob@recette.test",
  objet: "Secret",
  date: 100,
  destinataires: { to: [{ address: "alice@recette.test", name: null }] },
  non_lu: false,
};
const cle = (adresse: string): CleGardee => ({
  compte: 1,
  adresse,
  empreinte: "ABCD1234EF567890ABCD1234EF567890ABCD1234",
  armure: `ARMURE ${adresse}`,
});

function banc(options: {
  pgp: Contenu["pgp"];
  publiques?: string[];
  privees?: string[];
  verification?: EtatSignature;
}) {
  const trousseau = {
    publique: async (a: string) =>
      options.publiques?.includes(a) ? cle(a) : undefined,
    privees: async () => (options.privees ?? []).map(cle),
  } as unknown as Trousseau;
  const moteur = {
    verifier: vi.fn(async () => options.verification),
    importerPrivee: vi.fn(async (_armure: string, phrase: string) => {
      if (phrase !== "bonne phrase") throw new Error("phrase fausse");
    }),
    dechiffrer: vi.fn(async () => ({
      contenu: {
        texte: "Le code est 4521.",
        html: '<p onclick="x()">Le code est <b>4521</b>.<script>alert(1)</script><img src="https://pistage.test/p.gif"></p>',
        pieces: [
          { nom: "plan.txt", type: "text/plain", octets: new Uint8Array([65]) },
        ],
      },
      signature: {
        etat: "valide",
        adresse: "bob@recette.test",
        empreinte: "AB",
      },
    })),
  };
  const lire = vi.fn(async () => "SOURCE BRUTE");
  const vue = render(() => (
    <LettrePgp
      message={MESSAGE}
      contenu={{ html: "", images: [], pieces: [], pgp: options.pgp }}
      trousseau={trousseau}
      charger={async () => moteur as never}
      lire={lire}
    />
  ));
  return { vue, moteur, lire };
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

it("dit chaque état de signature par un symbole et une phrase", () => {
  const etat = (e?: EtatSignature) => {
    const vue = render(() => <EtatSignaturePgp etat={e} />);
    const texte = vue.container.textContent;
    const role = vue.container.firstElementChild?.getAttribute("role");
    vue.unmount();
    return [role, texte];
  };
  expect(
    etat({
      etat: "valide",
      adresse: "bob@recette.test",
      empreinte: "ABCD1234EF56",
    }),
  ).toEqual([
    "status",
    `✓ ${t("pgpSignatureValid")} bob@recette.test (${t("pgpFingerprint")} ABCD 1234 EF56)`,
  ]);
  expect(etat({ etat: "invalide" })).toEqual([
    "alert",
    `✗ ${t("pgpSignatureInvalid")}`,
  ]);
  expect(etat({ etat: "cle_absente" })).toEqual([
    "status",
    `? ${t("pgpSignatureNoKey")}`,
  ]);
  expect(etat(undefined)).toEqual([undefined, ""]);
});

it("vérifie une lettre signée avec la clé de son expéditeur, sans rien charger sans elle", async () => {
  const sans = banc({ pgp: "signe" });
  // La vérification s’annonce avant que la signature soit connue.
  sans.vue.getByText(t("pgpVerifying"));
  await sans.vue.findByText(t("pgpSignatureNoKey"), { exact: false });
  expect(sans.moteur.verifier).not.toHaveBeenCalled();
  expect(sans.lire).not.toHaveBeenCalled();
  sans.vue.unmount();
  const avec = banc({
    pgp: "signe",
    publiques: ["bob@recette.test"],
    verification: { etat: "invalide" },
  });
  await avec.vue.findByText(t("pgpSignatureInvalid"), { exact: false });
  expect(avec.lire).toHaveBeenCalledWith("1-1-7");
  expect(avec.moteur.verifier).toHaveBeenCalledWith("SOURCE BRUTE", [
    "ARMURE bob@recette.test",
  ]);
  avec.vue.unmount();
  // Une source injoignable n’est pas une signature invalide.
  const panne = banc({ pgp: "signe", publiques: ["bob@recette.test"] });
  panne.lire.mockRejectedValueOnce(new TypeError("coupure"));
  await panne.vue.findByText(t("pgpVerifyUnavailable"));
  expect(panne.vue.queryByRole("alert")).toBeNull();
});

it("déchiffre sur demande avec la phrase de la clé du destinataire, puis assainit et isole la lettre", async () => {
  const sans = banc({ pgp: "chiffre" });
  fireEvent.click(sans.vue.getByRole("button", { name: t("pgpDecrypt") }));
  await phrase(sans.vue, "bonne phrase");
  expect((await sans.vue.findByRole("alert")).textContent).toBe(
    t("pgpNoKeyToDecrypt"),
  );
  sans.vue.unmount();
  const { vue, moteur } = banc({
    pgp: "chiffre",
    privees: ["autre@recette.test", "alice@recette.test"],
    publiques: ["bob@recette.test"],
  });
  vue.getByText(t("pgpEncryptedLetter"));
  fireEvent.click(vue.getByRole("button", { name: t("pgpDecrypt") }));
  await phrase(vue, "fausse");
  await within(
    await vue.findByRole("dialog", { name: t("pgpPassphraseTitle") }),
  ).findByText(t("pgpPassphraseWrong"));
  expect(moteur.dechiffrer).not.toHaveBeenCalled();
  await phrase(vue, "bonne phrase");
  const cadre = (await vue.findByTitle(t("body"))) as HTMLIFrameElement;
  expect(cadre.getAttribute("sandbox")).toBe("");
  expect(moteur.dechiffrer).toHaveBeenCalledWith(
    "SOURCE BRUTE",
    { armure: "ARMURE alice@recette.test", phrase: "bonne phrase" },
    ["ARMURE bob@recette.test"],
  );
  const document = cadre.getAttribute("srcdoc") ?? "";
  expect(document).toContain("Le code est <b>4521</b>.");
  expect(document).toContain("default-src 'none'");
  for (const interdit of ["onclick", "<script", "alert(1)", "pistage.test"])
    expect(document).not.toContain(interdit);
  vue.getByText(t("pgpSignatureValid"), { exact: false });
  const piece = within(
    vue.getByRole("list", { name: t("pgpDecryptedParts") }),
  ).getByRole("link", { name: "plan.txt" });
  expect(piece.getAttribute("download")).toBe("plan.txt");
  expect(piece.getAttribute("href")).toMatch(/^blob:/);
});

it("ouvre le site d’une lettre déchiffrée sans rétablir les liens interdits", () => {
  const contenu = {
    texte: "",
    html: '<a href="javascript:alert(1)">X</a><a href="https://site.test" target="_top">Site</a>',
    pieces: [],
  };
  const vue = render(() => <LettreDechiffree contenu={contenu} />);
  const cadre = vue.getByTitle(t("body")) as HTMLIFrameElement;
  expect(cadre.getAttribute("sandbox")).toBe(
    "allow-popups allow-popups-to-escape-sandbox",
  );
  const doc = new DOMParser().parseFromString(cadre.srcdoc, "text/html");
  expect(doc.links).toHaveLength(1);
  expect(doc.links[0].target).toBe("_blank");
  expect(doc.links[0].rel).toBe("noopener noreferrer");
});

it("garde la politique du serveur pour le HTML, et le texte tel qu’il s’écrit", () => {
  expect(
    htmlDe({
      texte: "",
      html: '<a href="javascript:alert(1)">x</a><a href="https://pli.test">y</a><form><input></form><style>p{}</style>',
      pieces: [],
    }),
  ).toBe('<a>x</a><a href="https://pli.test">y</a>');
  expect(htmlDe({ texte: "a < b & c", html: "", pieces: [] })).toBe(
    "<pre>a &lt; b &amp; c</pre>",
  );
});

const trousseauDe = (privees: string[], publiques: string[] = []) =>
  ({
    publique: async (a: string) => (publiques.includes(a) ? cle(a) : undefined),
    privees: async () => privees.map(cle),
  }) as unknown as Trousseau;

it("ne cherche la clé de l’expéditeur qu’avec son adresse et un trousseau", async () => {
  const charger = vi.fn();
  for (const a of [
    {
      message: { ...MESSAGE, adresse: null },
      trousseau: trousseauDe([], ["bob@recette.test"]),
    },
    { message: MESSAGE, trousseau: undefined },
  ]) {
    expect(await verifierSignature({ ...a, charger, lire: vi.fn() })).toEqual({
      etat: "cle_absente",
    });
  }
  expect(charger).not.toHaveBeenCalled();
});

it("ouvre avec la première clé quand aucune ne vise un destinataire, et dit une phrase fausse", async () => {
  const moteur = {
    importerPrivee: vi.fn(async (_armure: string, phrase: string) => {
      if (phrase !== "bonne phrase") throw new Error("phrase fausse");
    }),
    dechiffrer: vi.fn(async () => ({ contenu: { texte: "", pieces: [] } })),
  };
  const a = {
    message: { ...MESSAGE, adresse: null },
    trousseau: trousseauDe(["premiere@recette.test", "seconde@recette.test"]),
    charger: async () => moteur as never,
    lire: async () => "SOURCE",
  };
  expect(await ouvrirLettre(a, "fausse")).toEqual({ fausse: true });
  await ouvrirLettre(a, "bonne phrase");
  // Sans adresse d’expéditeur, la lettre s’ouvre sans vérifier de signature.
  expect(moteur.dechiffrer).toHaveBeenCalledWith(
    "SOURCE",
    { armure: "ARMURE premiere@recette.test", phrase: "bonne phrase" },
    [],
  );
});

it("annonce le déchiffrement en cours, puis rend la main après une phrase fausse", async () => {
  const { vue, moteur } = banc({
    pgp: "chiffre",
    privees: ["alice@recette.test"],
  });
  let liberer = () => {};
  moteur.importerPrivee.mockImplementationOnce(
    () =>
      new Promise<void>((_, refuser) => {
        liberer = () => refuser(new Error("phrase fausse"));
      }),
  );
  fireEvent.click(vue.getByRole("button", { name: t("pgpDecrypt") }));
  // La première demande de phrase n’annonce pas d’erreur.
  const fenetre = await vue.findByRole("dialog", {
    name: t("pgpPassphraseTitle"),
  });
  expect(within(fenetre).queryByText(t("pgpPassphraseWrong"))).toBeNull();
  await phrase(vue, "fausse");
  await vue.findByText(t("pgpDecrypting"));
  expect(
    vue.getByRole("button", { name: t("pgpDecrypt") }).hasAttribute("disabled"),
  ).toBe(true);
  await waitFor(() => expect(moteur.importerPrivee).toHaveBeenCalled());
  liberer();
  await within(
    await vue.findByRole("dialog", { name: t("pgpPassphraseTitle") }),
  ).findByText(t("pgpPassphraseWrong"));
  await waitFor(() => expect(vue.queryByText(t("pgpDecrypting"))).toBeNull());
  expect(
    vue.getByRole("button", { name: t("pgpDecrypt") }).hasAttribute("disabled"),
  ).toBe(false);
});
