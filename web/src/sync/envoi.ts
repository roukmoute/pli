import { createSignal } from "solid-js";
import { t } from "../i18n";
import { adresseValide } from "./adresses";
import { ApiError, request } from "./api";
import type { Contenu } from "./brouillons-api";

interface Intent {
  operation: string;
  id: string;
  version: number;
  sansObjet: boolean;
  /** Absent d’une intention notée avant « Répondre à la suite ». */
  sortirDeLaPile?: boolean;
  /** Échéance d’un envoi programmé. */
  echeance?: number;
  fuseau?: string;
}

/** Ce que précise une commande d’envoi. */
export interface OptionsEnvoi {
  /** L’envoi sans objet a été confirmé. */
  sansObjet?: boolean;
  /** Une fois la lettre acceptée, son fil quitte « Répondre plus tard ». */
  sortirDeLaPile?: boolean;
  /** Heure Unix, en UTC, de la soumission programmée. */
  echeance?: number;
  /** Fuseau IANA dans lequel l’échéance a été choisie. */
  fuseau?: string;
}
export type Depot =
  | "en_attente"
  | "tentative"
  | "accepte"
  | "classe"
  | "incertain"
  | "refuse"
  | "annule";
/** Classe d’un refus du serveur d’envoi. */
export type Echec =
  | "identification"
  | "destinataire"
  | "taille"
  | "temporaire"
  | "definitive";
/** Réponse du serveur d’envoi à un destinataire. */
export interface ReponseRelais {
  adresse: string;
  code: number;
  texte: string;
}
export interface Recu {
  id: string;
  etat: Depot;
  destinataires?: ReponseRelais[];
  echec?: Echec;
  /** Heure Unix du prochain essai d’un envoi ajourné. */
  prochain_essai?: number;
  /** Heure Unix de la soumission d’un envoi programmé ou encore annulable. */
  echeance?: number;
  /** Fuseau choisi pour un envoi programmé. */
  fuseau?: string;
}
/** Ligne de la liste des envois. */
export interface EnvoiListe extends Recu {
  objet: string;
  date: number;
  adresses: string[];
  /** Brouillon envoyé, que « Modifier » rouvre une fois l’envoi annulé. */
  brouillon: string;
}
/** Décision sur un envoi à vérifier : le confirmer, ou l’envoyer de nouveau. */
export type Decision = "confirm" | "retry";
type Phase =
  | "pret"
  | "objet"
  | "preparation"
  | "verification"
  | Depot
  | "erreur";

/** Le serveur d’envoi a pris la lettre pour ce destinataire. */
export const acceptee = (r: ReponseRelais) => String(r.code).startsWith("2");

/** Reçus d’envoi du compte, consultés hors de la rédaction. */
export const recus = {
  async lire(id: string): Promise<Recu> {
    return (await request(`/sends/${id}`)).json();
  },
  async decider(id: string, decision: Decision): Promise<Recu> {
    return (await request(`/sends/${id}/${decision}`, "POST")).json();
  },
  async lister(): Promise<EnvoiListe[]> {
    return (await (await request("/sends")).json()).envois;
  },
  /** Annule un envoi qui attend sa soumission ; trop tard, le serveur répond 409. */
  async annuler(id: string): Promise<Recu> {
    return (await request(`/sends/${id}/cancel`, "POST")).json();
  },
};

/** Tant que le reçu peut encore changer, il est relu à ce rythme. */
const RELEVE: Partial<Record<Depot, number>> = {
  en_attente: 600,
  tentative: 600,
  accepte: 2500,
  // Chaque relecture relance la recherche de la lettre dans Envoyés.
  incertain: 5000,
};
/** Un envoi programmé se relit à son échéance, et au moins chaque minute. */
const ATTENTE_MAX = 60_000;
/**
 * Un essai ajourné de plusieurs minutes se relit plus calmement, et un envoi programmé
 * ou encore annulable vers son échéance.
 */
export function releve(recu: Recu) {
  if (recu.prochain_essai) return 5000;
  if (recu.etat === "en_attente" && recu.echeance)
    return Math.min(
      Math.max(recu.echeance * 1000 - Date.now(), 600),
      ATTENTE_MAX,
    );
  return RELEVE[recu.etat];
}

const api = {
  ...recus,
  async poster(i: Intent): Promise<Recu> {
    return (
      await request(`/drafts/${i.id}/send`, "POST", {
        operation: i.operation,
        version_attendue: i.version,
        confirmer_sans_objet: i.sansObjet,
        // Un envoi ordinaire garde le corps que comprend aussi un serveur plus ancien.
        ...(i.sortirDeLaPile === true && { sortir_de_la_pile: true }),
        ...(i.echeance !== undefined && {
          echeance: i.echeance,
          fuseau: i.fuseau,
        }),
      })
    ).json();
  },
};

interface BrouillonAEnvoyer {
  compte?: number;
  id: () => string;
  contenu: () => Contenu;
  piecesPretes: () => boolean;
  enregistrer: () => Promise<{ id: string; version: number } | undefined>;
  classer: (version: number) => void;
}

function intentionValide(i: Intent | null, id: string): i is Intent {
  return (
    i?.id === id &&
    typeof i.operation === "string" &&
    Number.isInteger(i.version) &&
    typeof i.sansObjet === "boolean"
  );
}

function validation(d: BrouillonAEnvoyer) {
  const adresses = Object.values(d.contenu().destinataires).flat();
  if (!adresses.length || adresses.some((a) => !adresseValide(a.address)))
    return t("sendAddresses");
  if (!d.piecesPretes()) return t("sendAttachments");
}

/** L’onglet ne conserve que le reçu et la version expressément soumis. */
function memoire(d: BrouillonAEnvoyer) {
  const cle = () => `pli.envoi.${d.compte}.${d.id()}`;
  return {
    lire(): Intent | undefined {
      try {
        const json = sessionStorage.getItem(cle());
        if (json) {
          const i = JSON.parse(json) as Intent;
          if (intentionValide(i, d.id())) return i;
        }
      } catch {
        /* Le stockage d’onglet peut être désactivé. */
      }
    },
    noter(i?: Intent) {
      try {
        if (i) sessionStorage.setItem(cle(), JSON.stringify(i));
        else sessionStorage.removeItem(cle());
      } catch {
        /* La clé reste en mémoire pour le rejeu. */
      }
    },
  };
}

type Acces = Pick<typeof api, "poster" | "lire" | "decider" | "annuler">;

export function creerEnvoi(d: BrouillonAEnvoyer, acces: Acces = api) {
  const mem = memoire(d);
  const [etat, montrer] = createSignal<Phase>("pret");
  const [erreur, expliquer] = createSignal("");
  const [refusAnnulation, refuserAnnulation] = createSignal("");
  const [recu, retenir] = createSignal<Recu>();
  let phase: Phase = "pret";
  let intention: Intent | undefined;
  let minuterie: number | undefined;
  let actif = true;
  let lecture: Promise<void> | undefined;
  function publier(nouvelle: Phase) {
    phase = nouvelle;
    montrer(nouvelle);
  }
  function echec(message: string) {
    expliquer(message);
    publier("erreur");
  }
  function recevoir(nouveau: Recu, i: Intent) {
    if (!actif) return;
    retenir(nouveau);
    // Annulé, l’envoi ne repartira pas : le brouillon redevient modifiable.
    if (nouveau.etat === "annule") {
      intention = undefined;
      mem.noter();
    }
    publier(nouveau.etat);
    if (nouveau.etat === "classe") d.classer(i.version);
    const attente = releve(nouveau);
    if (attente) minuterie = window.setTimeout(() => void verifier(), attente);
  }
  async function poster(i: Intent) {
    try {
      recevoir(await acces.poster(i), i);
    } catch (e) {
      if (!actif) return;
      if (e instanceof ApiError && e.status < 500) {
        intention = undefined;
        mem.noter();
        if (e.code === "objet_vide") publier("objet");
        else echec(e.message);
      } else publier("verification");
    }
  }
  async function relever(i: Intent) {
    try {
      recevoir(await acces.lire(i.operation), i);
    } catch (e) {
      if (!actif) return;
      if (e instanceof ApiError && e.status === 404) await poster(i);
      else if (phase === "accepte")
        recevoir({ ...recu(), id: i.operation, etat: "accepte" }, i);
      else publier("verification");
    }
  }
  function verifier() {
    if (!intention || lecture) return lecture;
    window.clearTimeout(minuterie);
    lecture = relever(intention).finally(() => {
      lecture = undefined;
    });
    return lecture;
  }
  // Une décision ne porte que sur un envoi encore à vérifier.
  async function decider(decision: Decision) {
    const i = intention;
    if (!i || phase !== "incertain") return;
    window.clearTimeout(minuterie);
    try {
      recevoir(await acces.decider(i.operation, decision), i);
    } catch {
      if (actif) publier("verification");
    }
  }
  function reprendre() {
    if (phase !== "pret") return;
    intention = mem.lire();
    if (intention) {
      publier("en_attente");
      void verifier();
    }
  }
  /** Annule l’envoi qui attend sa soumission. Trop tard, le reçu relu dit l’état réel. */
  async function annuler() {
    const i = intention;
    if (!i || phase !== "en_attente") return;
    window.clearTimeout(minuterie);
    refuserAnnulation("");
    try {
      recevoir(await acces.annuler(i.operation), i);
    } catch (e) {
      if (!actif) return;
      if (!(e instanceof ApiError && e.status === 409))
        refuserAnnulation(t("cancelUnavailable"));
      await verifier();
    }
  }
  async function envoyer(options: OptionsEnvoi = {}) {
    if (!["pret", "objet", "erreur", "refuse", "annule"].includes(phase))
      return;
    const obstacle = validation(d);
    if (obstacle) return echec(obstacle);
    const confirme = options.sansObjet === true;
    if (!d.contenu().objet.trim() && !confirme) return publier("objet");
    publier("preparation");
    const base = await d.enregistrer().catch(() => undefined);
    if (!actif) return;
    if (!base) return echec(t("sendSaveError"));
    intention = {
      ...base,
      operation: crypto.randomUUID(),
      sansObjet: confirme,
      sortirDeLaPile: options.sortirDeLaPile === true,
      ...(options.echeance !== undefined && {
        echeance: options.echeance,
        fuseau: options.fuseau,
      }),
    };
    mem.noter(intention);
    await poster(intention);
  }
  return {
    etat,
    erreur,
    recu,
    refusAnnulation,
    confirmer: () => decider("confirm"),
    renvoyer: () => decider("retry"),
    annuler,
    verifier,
    reprendre,
    envoyer,
    renoncer: () => publier("pret"),
    verrouille: () =>
      [
        "preparation",
        "verification",
        "en_attente",
        "tentative",
        "accepte",
        "classe",
        "incertain",
      ].includes(etat()),
    arreter() {
      actif = false;
      window.clearTimeout(minuterie);
    },
    fermer() {
      if (phase === "classe" || phase === "refuse") mem.noter();
    },
  };
}
export type Envoi = ReturnType<typeof creerEnvoi>;
