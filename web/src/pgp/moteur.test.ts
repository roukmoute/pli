// @vitest-environment node
// OpenPGP.js reconnaît les octets du realm Node, pas ceux que fournit jsdom.
import { generateKey } from "openpgp";
import { beforeAll, describe, expect, it } from "vitest";
import { lire } from "./mime";
import {
  dechiffrer,
  importerPrivee,
  importerPublique,
  publiqueDe,
  sceller,
  verifier,
} from "./moteur";

interface Essai {
  privee: string;
  publique: string;
}
const essai = async (adresse: string, phrase?: string): Promise<Essai> => {
  const { privateKey, publicKey } = await generateKey({
    userIDs: [{ name: adresse.split("@")[0], email: adresse }],
    ...(phrase && { passphrase: phrase }),
  });
  return { privee: privateKey, publique: publicKey };
};

let alice: Essai;
let bob: Essai;
let intrus: Essai;
beforeAll(async () => {
  [alice, bob, intrus] = await Promise.all([
    essai("alice@recette.test", "secret d’Alice"),
    essai("bob@recette.test", "secret de Bob"),
    essai("intrus@recette.test", "autre"),
  ]);
});

const LETTRE = {
  texte: "Le code du portail est 4521.",
  html: "",
  pieces: [
    {
      nom: "plan.txt",
      type: "text/plain",
      octets: new TextEncoder().encode("Plan secret"),
    },
  ],
};

describe("Garder les clés", () => {
  it("ouvre une clé protégée avec sa phrase, protège une clé nue et refuse une phrase fausse", async () => {
    const lue = await importerPrivee(alice.privee, "secret d’Alice");
    expect(lue.adresses).toEqual(["alice@recette.test"]);
    expect(lue.empreinte).toMatch(/^[0-9A-F]{40}$/);
    expect(lue.armure).toContain("BEGIN PGP PRIVATE KEY BLOCK");
    await expect(importerPrivee(alice.privee, "faux")).rejects.toThrow();
    await expect(importerPrivee(alice.privee, "")).rejects.toThrow();
    // Une clé nue est gardée chiffrée : sa phrase est désormais exigée.
    const nue = await essai("nue@recette.test");
    const protegee = await importerPrivee(nue.privee, "nouvelle phrase");
    await expect(importerPrivee(protegee.armure, "autre")).rejects.toThrow();
    await importerPrivee(protegee.armure, "nouvelle phrase");
  });

  it("lit une clé publique, en tire une d’une clé privée, et refuse une clé privée", async () => {
    const lue = await importerPublique(bob.publique);
    expect(lue.adresses).toEqual(["bob@recette.test"]);
    expect(lue.armure).toContain("BEGIN PGP PUBLIC KEY BLOCK");
    await expect(importerPublique(bob.privee)).rejects.toThrow();
    expect(
      (await importerPublique(await publiqueDe(alice.privee))).empreinte,
    ).toBe((await importerPublique(alice.publique)).empreinte);
  });
});

describe("Sceller, déchiffrer et vérifier", () => {
  const signataire = () => ({ armure: alice.privee, phrase: "secret d’Alice" });

  it("signe une lettre que vérifie sa clé, mais pas une autre ni une lettre altérée", async () => {
    const entite = await sceller(LETTRE, { signer: signataire(), pour: [] });
    expect(entite).toMatch(/^Content-Type: multipart\/signed;/);
    expect(lire(entite).texte).toBe(LETTRE.texte);
    expect(await verifier(entite, [alice.publique])).toEqual({
      etat: "valide",
      adresse: "alice@recette.test",
      empreinte: (await importerPublique(alice.publique)).empreinte,
    });
    expect(await verifier(entite, [bob.publique])).toEqual({
      etat: "cle_absente",
    });
    expect(await verifier(entite, [])).toEqual({ etat: "cle_absente" });
    // Une phrase à espaces ne peut venir ni de l’armure base64 ni de la frontière.
    const alteree = entite.replace("est 4521.", "est 4522.");
    expect(alteree).not.toBe(entite);
    expect(await verifier(alteree, [alice.publique])).toEqual({
      etat: "invalide",
    });
    // Une lettre qui n’est pas signée ne dit rien.
    expect(
      await verifier("Content-Type: text/plain\r\n\r\nx", []),
    ).toBeUndefined();
  });

  it("chiffre et signe en une passe : le destinataire lit le texte, la pièce et la signature", async () => {
    const entite = await sceller(LETTRE, {
      signer: signataire(),
      pour: [bob.publique, alice.publique],
    });
    expect(entite).toMatch(/^Content-Type: multipart\/encrypted;/);
    expect(entite).not.toContain("code du portail");
    expect(entite).not.toContain("Plan secret");
    const { contenu, signature } = await dechiffrer(
      entite,
      { armure: bob.privee, phrase: "secret de Bob" },
      [alice.publique],
    );
    expect(contenu.texte).toBe(LETTRE.texte);
    expect(
      contenu.pieces.map((p) => [p.nom, new TextDecoder().decode(p.octets)]),
    ).toEqual([["plan.txt", "Plan secret"]]);
    expect(signature?.etat).toBe("valide");
    // L’expéditrice relit sa copie ; sans la clé de vérification, la signature reste inconnue.
    const copie = await dechiffrer(entite, signataire(), []);
    expect(copie.contenu.texte).toBe(LETTRE.texte);
    expect(copie.signature).toEqual({ etat: "cle_absente" });
    // Un intrus ne déchiffre rien, et une phrase fausse n’ouvre pas la clé.
    await expect(
      dechiffrer(entite, { armure: intrus.privee, phrase: "autre" }, []),
    ).rejects.toThrow();
    await expect(
      dechiffrer(entite, { armure: bob.privee, phrase: "faux" }, []),
    ).rejects.toThrow();
  });

  it("chiffre sans signer, et ne scelle pas une lettre sans clé", async () => {
    const entite = await sceller(LETTRE, { pour: [bob.publique] });
    const { contenu, signature } = await dechiffrer(
      entite,
      { armure: bob.privee, phrase: "secret de Bob" },
      [alice.publique],
    );
    expect(contenu.texte).toBe(LETTRE.texte);
    expect(signature).toBeUndefined();
    await expect(sceller(LETTRE, { pour: [] })).rejects.toThrow();
    await expect(
      dechiffrer("Content-Type: text/plain\r\n\r\nx", signataire(), []),
    ).rejects.toThrow();
  });
});
