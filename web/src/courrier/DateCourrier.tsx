import type { JSX } from "@solidjs/web";
import {
  createContext,
  createEffect,
  createSignal,
  useContext,
} from "solid-js";
import { t } from "../i18n";
import { affichage, formateur } from "../i18n/dates";
import { fuseauLocal, instantDe, muraleDe } from "../sync/fuseaux";

const heure = formateur({ timeStyle: "short" });
const date = formateur({ day: "2-digit", month: "2-digit", year: "numeric" });
const complet = formateur({ dateStyle: "full", timeStyle: "short" });
const zone = () => affichage().fuseau ?? fuseauLocal();

// Les dates voisines se calculent dans le calendrier, puis chaque minuit dans le
// fuseau de la boîte. Deux minuits peuvent être espacés de 23 ou de 25 heures.
function joursCourants() {
  const fuseau = zone();
  const { date } = muraleDe(Date.now() / 1000, fuseau);
  function dateDecalee(decalage: number) {
    const jour = new Date(date);
    jour.setUTCDate(jour.getUTCDate() + decalage);
    return jour.toISOString().slice(0, 10);
  }
  function minuit(decalage: number) {
    const jour = dateDecalee(decalage);
    const debut = instantDe(jour, "00:00", fuseau);
    // Si minuit est sauté ou se répète, partir de la dernière minute de la veille.
    if (
      muraleDe(debut, fuseau).date !== jour ||
      muraleDe(debut - 1, fuseau).date === jour
    ) {
      return instantDe(dateDecalee(decalage - 1), "23:59", fuseau) + 60;
    }
    return debut;
  }
  return { fuseau, hier: minuit(-1), aujourdHui: minuit(0), demain: minuit(1) };
}

const Calendrier = createContext(joursCourants);

/** Un seul réveil pour toutes les listes, sans recharger le courrier. */
export function JoursCourrier(props: { children: JSX.Element }) {
  const [jours, changer] = createSignal(joursCourants());
  createEffect(zone, () => {
    let minuterie: number;
    function verifier() {
      window.clearTimeout(minuterie);
      let courant = jours();
      const instant = Date.now() / 1000;
      if (
        zone() !== courant.fuseau ||
        instant < courant.aujourdHui ||
        instant >= courant.demain
      ) {
        courant = joursCourants();
        changer(courant);
      }
      minuterie = window.setTimeout(
        verifier,
        courant.demain * 1000 - Date.now(),
      );
    }
    verifier();
    document.addEventListener("visibilitychange", verifier);
    window.addEventListener("pageshow", verifier);
    return () => {
      window.clearTimeout(minuterie);
      document.removeEventListener("visibilitychange", verifier);
      window.removeEventListener("pageshow", verifier);
    };
  });
  return <Calendrier value={jours}>{props.children}</Calendrier>;
}

/** L’instant Unix de la lettre reste disponible au survol et dans la balise time. */
export function DateCourrier(props: { instant: number; class?: string }) {
  const jours = useContext(Calendrier);
  const moment = () => props.instant * 1000;
  function texte() {
    const { hier, aujourdHui, demain } = jours();
    if (props.instant < hier || props.instant >= demain)
      return date().format(moment());
    const hhmm = heure().format(moment());
    return props.instant >= aujourdHui ? hhmm : `${t("yesterdayAt")} ${hhmm}`;
  }
  return (
    <time
      class={props.class}
      datetime={new Date(moment()).toISOString()}
      title={complet().format(moment())}
    >
      {texte()}
    </time>
  );
}
