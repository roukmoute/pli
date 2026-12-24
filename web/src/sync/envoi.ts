import { createSignal } from "solid-js";
import { t } from "../i18n";
import { adresseValide } from "./adresses";
import { ApiError, requeteDe } from "./api";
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
  /** Heure Unix où le fil remonte sans réponse. */
  remonter?: number;
  /** La lettre part scellée : sans son entité, la demande ne se rejoue pas. */
  pgp?: boolean;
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
  /** Heure Unix où le fil remonte sans réponse, comme le « Bubble Up » de HEY. */
  remonter?: number;
  /** Entité PGP/MIME signée ou chiffrée dans le navigateur, pièces comprises. */
  corpsPgp?: string;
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

/**
 * Entités scellées des demandes en cours, gardées en mémoire de l’onglet le temps d’être
 * reçues : une entité n’est ni gardée pour un rejeu ni écrite sur le disque.
 */
const scellees = new Map<string, string>();

/** La soumission et le suivi de son reçu utilisent toujours la même boîte. */
function accesEnvoi(compte?: number) {
  const appeler = requeteDe(compte);
  return {
    async lire(id: string): Promise<Recu> {
      return (await appeler(`/sends/${id}`)).json();
    },
    async decider(id: string, decision: Decision): Promise<Recu> {
      return (await appeler(`/sends/${id}/${decision}`, "POST")).json();
    },
    async lister(): Promise<EnvoiListe[]> {
      return (await (await appeler("/sends")).json()).envois;
    },
    /** Annule un envoi qui attend sa soumission ; trop tard, le serveur répond 409. */
    async annuler(id: string): Promise<Recu> {
      return (await appeler(`/sends/${id}/cancel`, "POST")).json();
    },
    async poster(i: Intent): Promise<Recu> {
      const entite = scellees.get(i.operation);
      // Une lettre voulue scellée ne part jamais en clair : sans son entité, à relancer.
      if (i.pgp && entite === undefined)
        throw new ApiError(409, "pgp_a_relancer", t("pgpReplayLost"));
      const recu = (
        await appeler(`/drafts/${i.id}/send`, "POST", {
          operation: i.operation,
          version_attendue: i.version,
          confirmer_sans_objet: i.sansObjet,
          // Un envoi ordinaire garde le corps que comprend aussi un serveur plus ancien.
          ...(i.sortirDeLaPile === true && { sortir_de_la_pile: true }),
          ...(i.echeance !== undefined && {
            echeance: i.echeance,
            fuseau: i.fuseau,
          }),
          ...(i.remonter !== undefined && { remonter_le: i.remonter }),
          ...(entite !== undefined && { corps_pgp: entite }),
        })
      ).json();
      scellees.delete(i.operation);
      return recu;
    },
  };
}
export const recus = accesEnvoi();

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

type Acces = Pick<typeof recus, "poster" | "lire" | "decider" | "annuler">;

/** Le serveur a refusé la demande elle-même : la renvoyer telle quelle n’y changerait rien. */
const refusee = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.status < 500;
const statut = (e: unknown, code: number) =>
  e instanceof ApiError && e.status === code;
/** Un objet vide attend sa confirmation. */
const objetAConfirmer = (d: BrouillonAEnvoyer, options: OptionsEnvoi) =>
  !d.contenu().objet.trim() && options.sansObjet !== true;
/** Phases après lesquelles l’onglet n’a plus de demande à rejouer. */
const TERMINEES: readonly Phase[] = ["classe", "refuse"];
const VERROUILLEES: readonly Phase[] = [
  "preparation",
  "verification",
  "en_attente",
  "tentative",
  "accepte",
  "classe",
  "incertain",
];

/** Demande d’envoi de la version enregistrée, sous une nouvelle clé. */
function nouvelleIntention(
  base: { id: string; version: number },
  options: OptionsEnvoi,
): Intent {
  const operation = crypto.randomUUID();
  if (options.corpsPgp !== undefined) scellees.set(operation, options.corpsPgp);
  return {
    ...base,
    operation,
    sansObjet: options.sansObjet === true,
    sortirDeLaPile: options.sortirDeLaPile === true,
    ...(options.echeance !== undefined && {
      echeance: options.echeance,
      fuseau: options.fuseau,
    }),
    ...(options.remonter !== undefined && { remonter: options.remonter }),
    ...(options.corpsPgp !== undefined && { pgp: true }),
  };
}

export function creerEnvoi(
  d: BrouillonAEnvoyer,
  acces: Acces = accesEnvoi(d.compte),
) {
  const mem = memoire(d);
  const [etat, montrer] = createSignal<Phase>("pret");
  const [erreur, expliquer] = createSignal("");
  const [refusAnnulation, refuserAnnulation] = createSignal("");
  const [recu, retenir] = createSignal<Recu>();
  // Heure où le fil de la lettre remonte sans réponse, comme le « Bubble Up » de HEY.
  const [remontee, retenirRemontee] = createSignal<number>();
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
      if (refusee(e)) {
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
      if (statut(e, 404)) await poster(i);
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
  // Une décision ne porte que sur un envoi encore à vérifier, une annulation sur un
  // envoi qui attend sa soumission.
  async function agir(
    attendue: Phase,
    appel: (operation: string) => Promise<Recu>,
    panne: (e: unknown) => unknown,
  ) {
    const i = intention;
    if (!i || phase !== attendue) return;
    window.clearTimeout(minuterie);
    try {
      recevoir(await appel(i.operation), i);
    } catch (e) {
      if (actif) await panne(e);
    }
  }
  const decider = (decision: Decision) =>
    agir(
      "incertain",
      (operation) => acces.decider(operation, decision),
      () => publier("verification"),
    );
  function reprendre() {
    if (phase !== "pret") return;
    intention = mem.lire();
    if (intention) {
      retenirRemontee(intention.remonter);
      publier("en_attente");
      void verifier();
    }
  }
  /** Annule l’envoi qui attend sa soumission. Trop tard, le reçu relu dit l’état réel. */
  function annuler() {
    refuserAnnulation("");
    return agir("en_attente", acces.annuler, (e) => {
      if (!statut(e, 409)) refuserAnnulation(t("cancelUnavailable"));
      return verifier();
    });
  }
  async function envoyer(options: OptionsEnvoi = {}) {
    if (!["pret", "objet", "erreur", "refuse", "annule"].includes(phase))
      return;
    const obstacle = validation(d);
    if (obstacle) return echec(obstacle);
    if (objetAConfirmer(d, options)) return publier("objet");
    publier("preparation");
    const base = await d.enregistrer().catch(() => undefined);
    if (!actif) return;
    if (!base) return echec(t("sendSaveError"));
    intention = nouvelleIntention(base, options);
    retenirRemontee(options.remonter);
    mem.noter(intention);
    await poster(intention);
  }
  return {
    etat,
    erreur,
    recu,
    remontee,
    refusAnnulation,
    confirmer: () => decider("confirm"),
    renvoyer: () => decider("retry"),
    annuler,
    verifier,
    reprendre,
    envoyer,
    renoncer: () => publier("pret"),
    verrouille: () => VERROUILLEES.includes(etat()),
    arreter() {
      actif = false;
      window.clearTimeout(minuterie);
    },
    fermer() {
      if (TERMINEES.includes(phase)) mem.noter();
    },
  };
}
export type Envoi = ReturnType<typeof creerEnvoi>;
