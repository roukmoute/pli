import { onSettled, Show } from "solid-js";
import { t } from "../i18n";
import type { Courrier, Fil } from "../sync";
import type { Lectures } from "../sync/lecture";
import type { Selection } from "../sync/selection";
import { CommandesClassement } from "./Classement";
import styles from "./courrier.module.css";
import { dates, nomDe, objetDe, Portrait } from "./Ligne";
import { Rendu } from "./Message";

// Distance à la zone visible sous laquelle l’aperçu d’une carte se charge.
const APPROCHE = "600px 0px";

/**
 * Aperçu du corps assaini, dans une hauteur fixe. Il se charge à l’approche de la
 * zone visible, sans marquer le message comme lu.
 */
function Apercu(props: { message: string; lectures: Lectures }) {
  const ressource = props.lectures.corps(props.message);
  let zone!: HTMLDivElement;
  const disponible = () => {
    const etat = ressource.etat();
    return etat.statut === "pret" && etat.valeur.etat === "disponible"
      ? etat.valeur.contenu
      : undefined;
  };
  onSettled(() => {
    const veille = new IntersectionObserver(
      (entrees) => {
        if (!entrees.some((entree) => entree.isIntersecting)) return;
        veille.disconnect();
        void ressource.charger();
      },
      { rootMargin: APPROCHE },
    );
    veille.observe(zone);
    return () => veille.disconnect();
  });
  return (
    <div ref={zone} class={styles.apercuCarte}>
      <Show
        when={disponible()}
        keyed
        fallback={
          <p role="status">
            {t(
              ressource.etat().statut === "chargement"
                ? "previewLoading"
                : "previewUnavailable",
            )}
          </p>
        }
      >
        {(contenu) => <Rendu id={props.message} contenu={contenu} apercu />}
      </Show>
    </div>
  );
}

/** Carte de lecture du Flux : une lettre d’information, son aperçu et son classement. */
export function CarteFlux(props: {
  fil: Fil;
  courrier: Courrier;
  selection: Selection;
  focus: () => void;
  /** Rejoint la lettre dans son fil. */
  ouvrir: () => void;
  /** Après un classement : le focus rejoint une carte voisine. */
  apres: () => void;
}) {
  const date = () => new Date(props.fil.date * 1000);
  const objet = () => `objet-${props.fil.id}`;
  return (
    <li
      class={styles.carteFlux}
      data-choisi={
        props.selection.choisis().has(props.fil.id) ? "oui" : undefined
      }
    >
      <article aria-labelledby={objet()}>
        <header>
          <Portrait fil={props.fil} selection={props.selection} />
          <button
            type="button"
            class={styles.enteteCarte}
            data-fil={props.fil.id}
            onFocus={props.focus}
            onClick={props.ouvrir}
          >
            <span class={styles.sr}>
              {t(props.fil.non_lu ? "unread" : "read")}
            </span>
            <span class={styles.correspondant}>{nomDe(props.fil)}</span>
            <span id={objet()} class={styles.objetCarte}>
              {objetDe(props.fil)}
            </span>
            <time class={styles.date} datetime={date().toISOString()}>
              {dates().format(date())}
            </time>
          </button>
        </header>
        <Show
          when={props.fil.message}
          fallback={<p class={styles.extrait}>{props.fil.extrait}</p>}
        >
          {(message) => (
            <Apercu message={message()} lectures={props.courrier.lectures} />
          )}
        </Show>
        <footer class={styles.classer}>
          <CommandesClassement
            courrier={props.courrier}
            vue="flux"
            cibles={() => [props.fil.id]}
            adresses={() => [props.fil.expediteur.adresse]}
            decrit={objet()}
            apres={props.apres}
            class={styles.boutonLot}
          />
        </footer>
      </article>
    </li>
  );
}
