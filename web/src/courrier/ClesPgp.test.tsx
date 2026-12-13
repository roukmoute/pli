import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../i18n";
import { creerTrousseau, ouvrirBase } from "../pgp/trousseau";
import { ClesPgp } from "./ClesPgp";

let reseau: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  reseau = vi.fn();
  vi.stubGlobal("fetch", reseau);
});
afterEach(() => vi.unstubAllGlobals());

const PRIVEE =
  "-----BEGIN PGP PRIVATE KEY BLOCK-----\nprivee\n-----END PGP PRIVATE KEY BLOCK-----";

function banc() {
  const base = ouvrirBase("pli-cles-reglages");
  const trousseau = creerTrousseau(1, () => base);
  const moteur = {
    importerPrivee: vi.fn(async (armure: string, phrase: string) => {
      if (phrase !== "bonne phrase") throw new Error("phrase fausse");
      return {
        empreinte: "ABCD1234EF567890",
        adresses: [
          armure.includes("autre")
            ? "autre@recette.test"
            : "alice@recette.test",
        ],
        armure: "ARMURE CHIFFREE",
      };
    }),
    importerPublique: vi.fn(async (armure: string) => {
      if (!armure.includes("PUBLIC")) throw new Error("illisible");
      return {
        empreinte: "BBBB2222",
        adresses: ["bob@recette.test", "bob@ailleurs.test"],
        armure,
      };
    }),
  };
  const vue = render(() => (
    <ClesPgp
      identites={[{ adresse: "alice@recette.test" }]}
      trousseau={trousseau}
      charger={async () => moteur as never}
    />
  ));
  return { vue, trousseau, moteur };
}

function importer(
  vue: ReturnType<typeof render>,
  armure: string,
  phrase: string,
) {
  const groupe = vue.getByRole("group", {
    name: `${t("pgpPrivateKey")} · alice@recette.test`,
  });
  fireEvent.input(within(groupe).getByLabelText(t("pgpPrivateKeyArmor")), {
    target: { value: armure },
  });
  fireEvent.input(within(groupe).getByLabelText(t("pgpPassphraseTitle")), {
    target: { value: phrase },
  });
  fireEvent.click(
    within(groupe).getByRole("button", { name: t("pgpImportPrivate") }),
  );
  return groupe;
}

it("importe la clé privée de l’identité avec sa phrase, sans la garder dans la page ni l’envoyer", async () => {
  const { vue, trousseau } = banc();
  vue.getByText(t("pgpKeysHelp"));
  // Une armure n’est pas un texte : aucune correction orthographique ne la souligne.
  expect(
    vue.getByLabelText(t("pgpPrivateKeyArmor")).getAttribute("spellcheck"),
  ).toBe("false");
  let groupe = importer(vue, PRIVEE, "fausse");
  expect((await within(groupe).findByRole("alert")).textContent).toBe(
    t("pgpKeyInvalid"),
  );
  // La saisie est effacée, même refusée.
  expect(
    (within(groupe).getByLabelText(t("pgpPassphraseTitle")) as HTMLInputElement)
      .value,
  ).toBe("");
  groupe = importer(vue, `${PRIVEE} autre`, "bonne phrase");
  await within(groupe).findByText(t("pgpKeyOtherAddress"));
  importer(vue, PRIVEE, "bonne phrase");
  await vue.findByText("ABCD 1234 EF56 7890");
  expect((await trousseau.privee("alice@recette.test"))?.armure).toBe(
    "ARMURE CHIFFREE",
  );
  expect(document.body.innerHTML).not.toContain("privee");
  fireEvent.click(vue.getByRole("button", { name: t("pgpRemovePrivate") }));
  await vue.findByLabelText(t("pgpPrivateKeyArmor"));
  expect(await trousseau.privee("alice@recette.test")).toBeUndefined();
  expect(reseau).not.toHaveBeenCalled();
});

it("ajoute la clé publique d’un correspondant pour chacune de ses adresses, et la retire", async () => {
  const { vue, trousseau } = banc();
  await vue.findByText(t("pgpNoPublicKey"));
  const groupe = vue.getByRole("group", { name: t("pgpPublicKeys") });
  expect(
    within(groupe)
      .getByLabelText(t("pgpPublicKeyArmor"))
      .getAttribute("spellcheck"),
  ).toBe("false");
  const saisir = (armure: string) => {
    fireEvent.input(within(groupe).getByLabelText(t("pgpPublicKeyArmor")), {
      target: { value: armure },
    });
    fireEvent.click(
      within(groupe).getByRole("button", { name: t("pgpAddPublic") }),
    );
  };
  saisir("illisible");
  expect((await within(groupe).findByRole("alert")).textContent).toBe(
    t("pgpPublicInvalid"),
  );
  saisir("-----BEGIN PGP PUBLIC KEY BLOCK-----");
  const liste = await vue.findByRole("list", { name: t("pgpPublicKeys") });
  await waitFor(() =>
    expect(within(liste).getAllByRole("listitem")).toHaveLength(2),
  );
  fireEvent.click(
    within(liste).getByRole("button", {
      name: `${t("pgpRemovePublic")} bob@ailleurs.test`,
    }),
  );
  await waitFor(() =>
    expect(within(liste).getAllByRole("listitem")).toHaveLength(1),
  );
  expect((await trousseau.publiques()).map((c) => c.adresse)).toEqual([
    "bob@recette.test",
  ]);
  expect(reseau).not.toHaveBeenCalled();
});
