import { type CleLibelle, t } from "../i18n";
import type { Suivi } from "../sync/redaction";

const SUIVIS: Record<Suivi, CleLibelle | undefined> = {
  neuf: undefined,
  local: "draftLocal",
  synchronisation: "syncing",
  modifie: "draftUnsaved",
  envoi: "draftSaving",
  en_attente: "syncing",
  depose: "draftSynced",
  sans_dossier: "draftNoFolder",
  refuse: "draftRefused",
  perime: "draftStale",
  erreur: "draftSaveError",
};

/** Dit où en est l’enregistrement d’une rédaction. Rien tant qu’il n’y a rien à dire. */
export function libelleSuivi(suivi: Suivi) {
  const libelle = SUIVIS[suivi];
  return libelle ? t(libelle) : "";
}

/** Adresse d’une lettre dans son fil. */
export function cheminLettre(fil: string, message: string) {
  return `/fil/${encodeURIComponent(fil)}/message/${encodeURIComponent(message)}`;
}

/**
 * Ctrl ou Cmd + S enregistre la rédaction au lieu de la page du navigateur.
 * Rend de quoi retirer l’écoute.
 */
export function ecouterEnregistrement(enregistrer: () => void) {
  const raccourci = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      enregistrer();
    }
  };
  window.addEventListener("keydown", raccourci);
  return () => window.removeEventListener("keydown", raccourci);
}
