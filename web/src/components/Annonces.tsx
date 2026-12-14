import { createSignal } from "solid-js";
import styles from "../courrier/courrier.module.css";

/**
 * Messages destinés aux lecteurs d’écran : une seule zone, polie, les fait
 * entendre sans relire la liste. La zone se vide avant chaque message, pour
 * qu’un message répété s’entende de nouveau.
 */
export function creerAnnonces(
  attendre: (suite: () => void) => void = (suite) => {
    window.setTimeout(suite, 100);
  },
) {
  const [texte, poser] = createSignal("");
  let tour = 0;
  return {
    texte,
    annoncer(message: string) {
      const ici = ++tour;
      poser("");
      attendre(() => {
        if (ici === tour) poser(message);
      });
    },
  };
}
export type Annonces = ReturnType<typeof creerAnnonces>;

/** Les annonces du courrier, entendues dans la zone de sa barre. */
export const annonces = creerAnnonces();

/** Zone invisible où se font entendre les annonces. */
export function ZoneAnnonces(props: { annonces: Annonces }) {
  return (
    <p class={styles.sr} aria-live="polite" aria-atomic="true" data-annonces>
      {props.annonces.texte()}
    </p>
  );
}
