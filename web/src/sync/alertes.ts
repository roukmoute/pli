import { t } from "../i18n";
import type { Fil } from "./vues";

// Les mêmes modifications peuvent arriver par la boîte et la Réception unifiée.
// Un rattrapage à l'ouverture ne doit pas notifier l'ancien courrier.
const ouverture = Math.floor(Date.now() / 1000);
const vus = new Set<string>();

export function alerter(compte: number, fil: Fil) {
  if (!fil.alerte || !fil.non_lu || fil.date <= ouverture) return;
  const tag = JSON.stringify([compte, fil.message || fil.id, fil.date]);
  if (
    vus.has(tag) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  )
    return;
  try {
    const auteur =
      fil.expediteur.nom || fil.expediteur.adresse || t("unknownSender");
    const alerte = new Notification(`${t("personNotification")} ${auteur}`, {
      tag,
    });
    alerte.onclick = () => window.focus();
    vus.add(tag);
    if (vus.size > 256) vus.delete(vus.values().next().value ?? "");
  } catch {
    // Certains navigateurs refusent le constructeur même après autorisation.
  }
}
