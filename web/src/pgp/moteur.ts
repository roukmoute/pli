/**
 * Opérations OpenPGP. Ce module, et OpenPGP.js avec lui, ne se charge qu’à la demande :
 * le chargement initial du webmail ne le contient pas. Aucune clé privée n’en sort
 * déchiffrée, et rien ici n’écrit sur le réseau.
 */
import {
  createMessage,
  decrypt,
  decryptKey,
  encrypt,
  encryptKey,
  type Key,
  type PrivateKey,
  readKey,
  readMessage,
  readPrivateKey,
  readSignature,
  sign,
  verify,
} from "openpgp";
import {
  armureChiffree,
  binaire,
  type Contenu,
  entiteChiffree,
  entiteInterne,
  entiteSignee,
  lire,
  octetsDe,
  partieASigner,
  partiesSignees,
} from "./mime";

type Signatures = Awaited<ReturnType<typeof verify>>["signatures"];

/** Clé lue : son empreinte, les adresses de ses identités et son armure. */
export interface CleLue {
  empreinte: string;
  adresses: string[];
  armure: string;
}

/** Ce que dit la signature d’une lettre, sans couleur pour le dire. */
export type EtatSignature =
  | { etat: "valide"; adresse: string; empreinte: string }
  | { etat: "invalide" }
  | { etat: "cle_absente" };

function decrire(cle: Key, armure: string): CleLue {
  const adresses = cle.users
    .map((u) => u.userID?.email.toLowerCase())
    .filter((a): a is string => Boolean(a));
  return { empreinte: cle.getFingerprint().toUpperCase(), adresses, armure };
}

/**
 * Clé privée d’une identité : elle s’ouvre avec la phrase secrète, ou se protège par elle
 * si elle ne l’était pas. Seule son armure chiffrée est rendue.
 */
export async function importerPrivee(
  armure: string,
  phrase: string,
): Promise<CleLue> {
  if (!phrase) throw new Error("Phrase secrète absente.");
  const cle = await readPrivateKey({ armoredKey: armure });
  const protegee = cle.isDecrypted()
    ? await encryptKey({ privateKey: cle, passphrase: phrase })
    : cle;
  await decryptKey({ privateKey: protegee, passphrase: phrase });
  return decrire(protegee, protegee.armor());
}

/** Clé publique d’un correspondant. Une clé privée collée ici est refusée. */
export async function importerPublique(armure: string): Promise<CleLue> {
  const cle = await readKey({ armoredKey: armure });
  if (cle.isPrivate()) throw new Error("Clé privée refusée.");
  return decrire(cle, cle.armor());
}

/** Partie publique d’une clé privée gardée : la copie Envoyés se chiffre aussi pour elle. */
export async function publiqueDe(armure: string) {
  return (await readPrivateKey({ armoredKey: armure })).toPublic().armor();
}

/** Clé privée ouverte le temps d’une opération. Une phrase fausse lève une erreur. */
async function ouvrir(cle: { armure: string; phrase: string }) {
  return decryptKey({
    privateKey: await readPrivateKey({ armoredKey: cle.armure }),
    passphrase: cle.phrase,
  });
}

const publiques = (armures: string[]) =>
  Promise.all(armures.map((armoredKey) => readKey({ armoredKey })));

/**
 * Lettre scellée : chiffrée pour ces clés, signée en même temps si une clé privée est
 * donnée, ou seulement signée par une signature détachée.
 */
export async function sceller(
  contenu: Contenu,
  options: { signer?: { armure: string; phrase: string }; pour: string[] },
) {
  const interne = entiteInterne(contenu);
  const signataire: PrivateKey | undefined = options.signer
    ? await ouvrir(options.signer)
    : undefined;
  if (options.pour.length) {
    const armure = await encrypt({
      message: await createMessage({ binary: octetsDe(interne) }),
      encryptionKeys: await publiques(options.pour),
      ...(signataire && { signingKeys: signataire }),
    });
    return entiteChiffree(armure);
  }
  if (!signataire) throw new Error("Rien à signer ni à chiffrer.");
  const signee = partieASigner(interne);
  const signature = await sign({
    message: await createMessage({ binary: octetsDe(signee) }),
    signingKeys: signataire,
    detached: true,
  });
  return entiteSignee(signee, signature);
}

/** État d’une lettre d’après ses signatures et les clés connues de ses signataires. */
async function etatDe(
  signatures: Signatures,
  cles: Key[],
): Promise<EtatSignature | undefined> {
  const [premiere] = signatures;
  if (!premiere) return undefined;
  const cle = cles.find((c) =>
    c.getKeyIDs().some((id) => id.equals(premiere.keyID)),
  );
  if (!cle) return { etat: "cle_absente" };
  try {
    await premiere.verified;
  } catch {
    return { etat: "invalide" };
  }
  const { adresses, empreinte } = decrire(cle, "");
  return { etat: "valide", adresse: adresses[0] ?? "", empreinte };
}

/** Source brute d’une lettre chiffrée : son contenu et ce que dit sa signature. */
export async function dechiffrer(
  source: string,
  privee: { armure: string; phrase: string },
  verification: string[],
): Promise<{ contenu: Contenu; signature?: EtatSignature }> {
  const armure = armureChiffree(source);
  if (!armure) throw new Error("Lettre sans partie chiffrée.");
  const cles = await publiques(verification);
  const { data, signatures } = await decrypt({
    message: await readMessage({ armoredMessage: armure }),
    decryptionKeys: await ouvrir(privee),
    verificationKeys: cles,
    format: "binary",
  });
  const interne = binaire(data);
  // Une lettre signée puis chiffrée en deux couches porte sa signature à l’intérieur.
  const signature =
    (await etatDe(signatures, cles)) ?? (await verifier(interne, verification));
  return { contenu: lire(interne), signature };
}

/** Source brute d’une lettre signée : ce que dit sa signature. Sinon rien. */
export async function verifier(
  source: string,
  verification: string[],
): Promise<EtatSignature | undefined> {
  const parties = partiesSignees(source);
  if (!parties) return undefined;
  const cles = await publiques(verification);
  const signature = await readSignature({
    armoredSignature: parties.signature,
  });
  if (!cles.length) return { etat: "cle_absente" };
  const { signatures } = await verify({
    message: await createMessage({ binary: octetsDe(parties.signee) }),
    signature,
    verificationKeys: cles,
  });
  return etatDe(signatures, cles);
}
