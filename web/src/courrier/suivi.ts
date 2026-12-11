import { type CleLibelle, t } from "../i18n";
import type { Suivi } from "../sync/redaction";

const ERREURS: Partial<Record<Suivi, CleLibelle>> = {
  refuse: "draftRefused",
  perime: "draftStale",
  erreur: "draftSaveError",
};

/** La sauvegarde se fait en silence. Seules les difficultés demandent de l’attention. */
export function erreurEnregistrement(suivi: Suivi) {
  const libelle = ERREURS[suivi];
  return libelle && t(libelle);
}

/** Adresse d’une lettre dans son fil. */
export function cheminLettre(fil: string, message: string) {
  return `/fil/${encodeURIComponent(fil)}/message/${encodeURIComponent(message)}`;
}

/**
 * Ctrl ou Cmd + Entrée envoie la rédaction, comme le bouton Envoyer. Une touche
 * maintenue n’envoie qu’une fois. Rend de quoi retirer l’écoute.
 */
export function ecouterEnvoi(envoyer: () => void) {
  const raccourci = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      envoyer();
    }
  };
  window.addEventListener("keydown", raccourci);
  return () => window.removeEventListener("keydown", raccourci);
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
