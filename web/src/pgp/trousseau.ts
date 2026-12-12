/**
 * Clés OpenPGP gardées dans ce navigateur, par boîte : la clé privée de chaque identité,
 * chiffrée par sa phrase secrète, et les clés publiques des correspondants. Elles ne
 * partent jamais vers le serveur, et la déconnexion ne les efface pas.
 */
import type { CleLue } from "./moteur";

export interface CleGardee {
  compte: number;
  adresse: string;
  empreinte: string;
  armure: string;
}

type Magasin = "privees" | "publiques";
const MAGASINS: readonly Magasin[] = ["privees", "publiques"];

function requete<T>(demande: IDBRequest<T>) {
  return new Promise<T>((rendre, refuser) => {
    demande.onsuccess = () => rendre(demande.result);
    demande.onerror = () => refuser(demande.error);
  });
}

/** Base des clés, distincte du cache du courrier que la déconnexion efface. */
export function ouvrirBase(nom = "pli-cles"): Promise<IDBDatabase> {
  const demande = indexedDB.open(nom, 1);
  demande.onupgradeneeded = () => {
    for (const magasin of MAGASINS)
      demande.result.createObjectStore(magasin, {
        keyPath: ["compte", "adresse"],
      });
  };
  return requete(demande);
}

let ouverte: Promise<IDBDatabase> | undefined;
const base = () => {
  ouverte ??= ouvrirBase();
  return ouverte;
};

export function creerTrousseau(
  compte: number,
  ouvrir: () => Promise<IDBDatabase> = base,
) {
  async function magasin(nom: Magasin, mode: IDBTransactionMode) {
    return (await ouvrir()).transaction(nom, mode).objectStore(nom);
  }
  const cle = (adresse: string) => [compte, adresse.toLowerCase()];
  async function garder(nom: Magasin, adresse: string, lue: CleLue) {
    const gardee: CleGardee = {
      compte,
      adresse: adresse.toLowerCase(),
      empreinte: lue.empreinte,
      armure: lue.armure,
    };
    await requete((await magasin(nom, "readwrite")).put(gardee));
  }
  const lire = async (nom: Magasin, adresse: string) =>
    requete<CleGardee | undefined>(
      (await magasin(nom, "readonly")).get(cle(adresse)),
    );
  async function toutes(nom: Magasin) {
    const bornes = IDBKeyRange.bound([compte, ""], [compte, "\uffff"]);
    return requete<CleGardee[]>(
      (await magasin(nom, "readonly")).getAll(bornes),
    );
  }
  const retirer = async (nom: Magasin, adresse: string) => {
    await requete((await magasin(nom, "readwrite")).delete(cle(adresse)));
  };
  return {
    /** Clé privée de l’identité qui porte cette adresse. */
    privee: (adresse: string) => lire("privees", adresse),
    garderPrivee: (adresse: string, lue: CleLue) =>
      garder("privees", adresse, lue),
    retirerPrivee: (adresse: string) => retirer("privees", adresse),
    /** Clé publique du correspondant à cette adresse. */
    publique: (adresse: string) => lire("publiques", adresse),
    /** Une clé vaut pour chacune des adresses qu’elle porte. */
    async garderPublique(lue: CleLue) {
      for (const adresse of lue.adresses)
        await garder("publiques", adresse, lue);
    },
    retirerPublique: (adresse: string) => retirer("publiques", adresse),
    /** Clés publiques de la boîte, par adresse. */
    publiques: () => toutes("publiques"),
    /** Clés privées de la boîte, une par identité. */
    privees: () => toutes("privees"),
  };
}
export type Trousseau = ReturnType<typeof creerTrousseau>;
