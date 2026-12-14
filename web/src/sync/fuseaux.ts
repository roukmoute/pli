/** Heures murales et fuseaux IANA : la saisie d’une échéance et son affichage. */

import { formateur } from "../i18n/dates";

/** Fuseau du navigateur, proposé par défaut. */
export function fuseauLocal(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Fuseaux que connaît le navigateur. Sans cette liste, le sien seul. */
export function fuseaux(): string[] {
  const connus = Intl.supportedValuesOf?.("timeZone") ?? [];
  return connus.includes(fuseauLocal()) ? connus : [fuseauLocal(), ...connus];
}

const champs = (fuseau: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: fuseau,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });

/** Heure murale de l’instant (millisecondes) dans le fuseau, lue comme une heure UTC. */
function murale(instant: number, fuseau: string): number {
  const parties = champs(fuseau).formatToParts(instant);
  const valeur = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parties.find((p) => p.type === type)?.value);
  return Date.UTC(
    valeur("year"),
    valeur("month") - 1,
    valeur("day"),
    valeur("hour"),
    valeur("minute"),
    valeur("second"),
  );
}

/**
 * Instant Unix, en secondes, de l’heure murale `date` (AAAA-MM-JJ) et `heure` (HH:MM)
 * dans le fuseau. Le décalage dépend de l’instant cherché : une seconde passe corrige
 * le passage à l’heure d’été ou d’hiver. Une heure qui n’existe pas, sautée au
 * printemps, glisse d’autant.
 */
export function instantDe(date: string, heure: string, fuseau: string): number {
  const [annee, mois, jour] = date.split("-").map(Number);
  const [heures, minutes] = heure.split(":").map(Number);
  const voulue = Date.UTC(annee, mois - 1, jour, heures, minutes);
  let instant = voulue - (murale(voulue, fuseau) - voulue);
  instant = voulue - (murale(instant, fuseau) - instant);
  return Math.floor(instant / 1000);
}

/** Date (AAAA-MM-JJ) et heure (HH:MM) murales de l’instant Unix dans le fuseau. */
export function muraleDe(
  instant: number,
  fuseau: string,
): { date: string; heure: string } {
  const iso = new Date(murale(instant * 1000, fuseau)).toISOString();
  return { date: iso.slice(0, 10), heure: iso.slice(11, 16) };
}

/** Jour et heure de l’instant Unix dans le fuseau, dans la langue et le format choisis. */
export function formaterDans(instant: number, fuseau: string): string {
  return formateur({
    dateStyle: "full",
    timeStyle: "short",
    timeZone: fuseau,
  })().format(instant * 1000);
}
