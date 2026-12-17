import { type JSX, Portal } from "@solidjs/web";
import { createContext, createSignal, onSettled, useContext } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import styles from "./redaction.module.css";

/**
 * Places de la barre d’envoi, comme chez HEY : le trombone à côté d’« Enregistrer », et
 * le menu des options de la lettre. Les commandes y paraissent ; leurs fenêtres restent
 * là où elles naissent, si bien que replier le menu ne les ferme pas.
 */
export interface PlacesBarre {
  joindre: Element;
  options: Element;
}

const Places = createContext<Partial<PlacesBarre>>({});

/** Crée les places de la barre, avant les commandes qui s’y montrent. */
export function creerPlacesBarre(): PlacesBarre {
  const joindre = document.createElement("span");
  joindre.className = styles.placeJoindre;
  const options = document.createElement("div");
  options.className = styles.options;
  return { joindre, options };
}

export function FournirPlaces(props: {
  places: PlacesBarre;
  children: JSX.Element;
}) {
  return <Places value={props.places}>{props.children}</Places>;
}

/** Montre une commande à sa place dans la barre ; hors barre, là où elle naît. */
export function ALaPlace(props: {
  place: keyof PlacesBarre;
  children: JSX.Element;
}) {
  const place = useContext(Places)[props.place];
  return place ? (
    <Portal mount={place}>{props.children}</Portal>
  ) : (
    props.children
  );
}

/**
 * « Plus d’options » : modèles, lien de partage, pièces de Mes fichiers ou de kDrive,
 * signature et chiffrement. Le menu se replie par Échap, par un clic hors de lui, ou dès
 * qu’une commande qui ouvre une fenêtre part.
 */
export function MenuOptions(props: { places: PlacesBarre }) {
  const [ouvert, ouvrir] = createSignal(false);
  let bascule!: HTMLButtonElement;
  let panneau!: HTMLFieldSetElement;
  function replier(e: KeyboardEvent) {
    if (e.key !== "Escape" || !ouvert()) return;
    e.preventDefault();
    ouvrir(false);
    bascule.focus();
  }
  // Les commandes y arrivent par un Portal : les événements délégués suivent leur
  // composant d’origine. Le panneau les écoute donc dans le document lui-même.
  onSettled(() => {
    const fermer = (e: Event) => {
      if ((e.target as Element).closest("button")) ouvrir(false);
    };
    panneau.addEventListener("click", fermer);
    panneau.addEventListener("keydown", replier);
    return () => {
      panneau.removeEventListener("click", fermer);
      panneau.removeEventListener("keydown", replier);
    };
  });
  return (
    <div class={styles.menuOptions}>
      <button
        ref={bascule}
        type="button"
        class={styles.icone}
        aria-label={t("composeOptions")}
        aria-expanded={ouvert() ? "true" : "false"}
        onClick={() => ouvrir(!ouvert())}
        onKeyDown={replier}
      >
        <Icone nom="plus" libelle={t("composeOptions")} />
      </button>
      <fieldset
        ref={panneau}
        class={styles.panneauOptions}
        aria-label={t("composeOptions")}
        hidden={!ouvert()}
      >
        {props.places.options}
      </fieldset>
    </div>
  );
}
