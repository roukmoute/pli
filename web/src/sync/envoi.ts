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
}
type Depot =
  | "en_attente"
  | "tentative"
  | "accepte"
  | "classe"
  | "incertain"
  | "refuse";
interface Recu {
  id: string;
  etat: Depot;
}
type Phase =
  | "pret"
  | "objet"
  | "preparation"
  | "verification"
  | Depot
  | "erreur";

const api = {
  async poster(i: Intent): Promise<Recu> {
    return (
      await request(`/drafts/${i.id}/send`, "POST", {
        operation: i.operation,
        version_attendue: i.version,
        confirmer_sans_objet: i.sansObjet,
      })
    ).json();
  },
  async lire(id: string): Promise<Recu> {
    return (await request(`/sends/${id}`)).json();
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

export function creerEnvoi(d: BrouillonAEnvoyer, acces = api) {
  const mem = memoire(d);
  const [etat, montrer] = createSignal<Phase>("pret");
  const [erreur, expliquer] = createSignal("");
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
  function recevoir(recu: Recu, i: Intent) {
    if (!actif) return;
    publier(recu.etat);
    if (recu.etat === "classe") d.classer(i.version);
    if (["en_attente", "tentative", "accepte"].includes(recu.etat))
      minuterie = window.setTimeout(
        () => void verifier(),
        recu.etat === "accepte" ? 2500 : 600,
      );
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
        recevoir({ id: i.operation, etat: "accepte" }, i);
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
  function reprendre() {
    if (phase !== "pret") return;
    intention = mem.lire();
    if (intention) {
      publier("en_attente");
      void verifier();
    }
  }
  async function envoyer(confirme = false) {
    if (!["pret", "objet", "erreur", "refuse"].includes(phase)) return;
    const obstacle = validation(d);
    if (obstacle) return echec(obstacle);
    if (!d.contenu().objet.trim() && !confirme) return publier("objet");
    publier("preparation");
    const base = await d.enregistrer().catch(() => undefined);
    if (!actif) return;
    if (!base) return echec(t("sendSaveError"));
    intention = {
      ...base,
      operation: crypto.randomUUID(),
      sansObjet: confirme,
    };
    mem.noter(intention);
    await poster(intention);
  }
  return {
    etat,
    erreur,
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
