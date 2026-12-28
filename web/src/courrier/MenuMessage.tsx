import type { JSX } from "@solidjs/web";
import { onSettled } from "solid-js";
import { t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import styles from "./lecture.module.css";

export function Symbole(props: { nom: NomIcone; libelle: string }) {
  return (
    <span aria-hidden="true">
      <Icone nom={props.nom} libelle={props.libelle} />
    </span>
  );
}

/** Seul le panneau ouvert écoute le document. Il reste dans sa carte
 * pour la navigation au clavier, hors du flux pour la lecture. */
export function MenuMessage(props: {
  menu: HTMLDetailsElement;
  bouton: HTMLElement;
  children: JSX.Element;
}) {
  let panneau!: HTMLFieldSetElement;
  function placer() {
    const { top, bottom, right } = props.bouton.getBoundingClientRect();
    const bas = window.innerHeight - bottom;
    const dessus = top > bas;
    panneau.toggleAttribute("data-dessus", dessus);
    panneau.style.setProperty(
      "--decalage",
      `${dessus ? window.innerHeight - top : bottom}px`,
    );
    panneau.style.setProperty("--droite", `${window.innerWidth - right}px`);
  }
  function fermer() {
    props.menu.open = false;
  }
  function ailleurs(e: Event) {
    if (!props.menu.contains(e.target as Node)) fermer();
  }
  // Un clic ou une activation au clavier passe par le même événement.
  function choisir(e: Event) {
    if ((e.target as Element).closest("a,button")) fermer();
  }
  // Dans WebKit, Tab peut rester sur le résumé du <details> ouvert.
  // Une fois dans le panneau, la navigation redevient entièrement native.
  function entrer(e: KeyboardEvent) {
    if (
      e.key !== "Tab" ||
      e.shiftKey ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.defaultPrevented
    )
      return;
    const premiere = panneau.querySelector<HTMLElement>("button, a[href]");
    if (premiere) {
      e.preventDefault();
      premiere.focus({ preventScroll: true });
    }
  }
  onSettled(() => {
    placer();
    props.bouton.addEventListener("keydown", entrer);
    panneau.addEventListener("click", choisir);
    const zone = props.menu.closest("main");
    // Les clics dans le corps isolé d’un message ne remontent pas
    // au document. Le passage du focus dans l’iframe quitte la fenêtre.
    window.addEventListener("blur", fermer);
    window.addEventListener("resize", placer);
    zone?.addEventListener("scroll", fermer);
    document.addEventListener("pointerdown", ailleurs, true);
    document.addEventListener("focusin", ailleurs);
    return () => {
      props.bouton.removeEventListener("keydown", entrer);
      panneau.removeEventListener("click", choisir);
      window.removeEventListener("blur", fermer);
      window.removeEventListener("resize", placer);
      zone?.removeEventListener("scroll", fermer);
      document.removeEventListener("pointerdown", ailleurs, true);
      document.removeEventListener("focusin", ailleurs);
    };
  });

  return (
    <fieldset
      ref={panneau}
      // Firefox rend la zone défilante tabulable avant ses propres commandes.
      tabindex="-1"
      aria-label={t("messageActions")}
      class={styles.menuMessage}
    >
      {props.children}
    </fieldset>
  );
}
