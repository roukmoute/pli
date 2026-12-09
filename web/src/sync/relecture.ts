import { delaiReconnexion } from "./rattrapage";

/**
 * Lit le contenu d’une lettre à son ouverture, puis le relit de lui-même tant qu’il
 * manque : la messagerie, ou le serveur, peut revenir sans que le navigateur ait quitté
 * le réseau. Les essais s’espacent comme les reconnexions du direct, de 0,5 s à 30 s.
 * Hors ligne, rien ne part ; le retour du réseau relit aussitôt, rafraîchit aussi une
 * copie gardée sur l’appareil et reprend l’espacement à 0,5 s. Rend de quoi tout arrêter.
 */
export function relireSansClic(
  lire: () => Promise<void>,
  manque: () => boolean,
  copie: () => boolean,
): () => void {
  let essai = 0;
  let minuterie: number | undefined;
  let fermee = false;
  function tenter() {
    void lire().then(attendre);
  }
  function attendre() {
    if (fermee || !manque() || !navigator.onLine) return;
    minuterie = window.setTimeout(() => {
      if (manque()) tenter();
    }, delaiReconnexion(essai++));
  }
  function ouvrir() {
    window.clearTimeout(minuterie);
    if (manque() || copie()) tenter();
  }
  function retour() {
    essai = 0;
    ouvrir();
  }
  ouvrir();
  window.addEventListener("online", retour);
  return () => {
    fermee = true;
    window.clearTimeout(minuterie);
    window.removeEventListener("online", retour);
  };
}
