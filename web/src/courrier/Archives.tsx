import type { JSX } from "@solidjs/web";
import { createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { IndiceTouche, toucheAria } from "../clavier/barre-selection";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Dossier } from "../sync";
import type { Archives } from "../sync/archives";
import type { Etat } from "../sync/ressource";
import styles from "./courrier.module.css";
import { nomDossier } from "./noms";
import { normaliser } from "./texte";

// Le catalogue des dossiers se charge dès que la commande s’affiche :
// le geste d’archivage n’attendra pas le réseau.
export function CommandeArchiver(props: {
  archives: Archives;
  lancer: () => void;
  /** Dit la portée de l’action : message, fil ou sélection. */
  libelle: string;
  class?: string;
  /** Raccourci que le bouton porte, dans la barre de sélection ou sous la lettre. */
  raccourci?: "archiverSelection" | "archiverFil";
  /** Nom court affiché ; le libellé complet reste le nom du bouton. */
  court?: string;
}) {
  onSettled(() => props.archives.preparer());
  return (
    <button
      type="button"
      class={props.class}
      onClick={() => props.lancer()}
      data-raccourci={props.raccourci}
      aria-keyshortcuts={props.raccourci && toucheAria(props.raccourci)}
      aria-label={props.court && props.libelle}
    >
      <Show when={props.raccourci}>
        <Icone nom="archive" libelle={props.libelle} />
      </Show>
      {props.court ?? props.libelle}
      <Show when={props.raccourci}>
        {(nom) => <IndiceTouche nom={nom()} />}
      </Show>
    </button>
  );
}

/**
 * Boîte de dialogue modale. Le focus y reste, Échap renonce, et la fermeture
 * rend le focus à la commande qui l’a ouverte.
 */
export function Dialogue(props: {
  titre: string;
  renoncer: () => void;
  /** Place le focus sur « Annuler » à l’ouverture, avant une action définitive. */
  prudent?: boolean;
  /** Nom de la commande qui ferme la boîte quand il n’y a rien à annuler. */
  fermeture?: string;
  /** Le lecteur se ferme aussi par un clic sur le fond, sans action à confirmer. */
  apercu?: boolean;
  children: JSX.Element;
}) {
  let dialogue!: HTMLDialogElement;
  const titre = createUniqueId();
  const fermeture = () => props.fermeture || t("cancel");
  onSettled(() => {
    const origine = document.activeElement as HTMLElement;
    dialogue.showModal();
    // Ouverte, la boîte rend inerte le reste de la page : elle se ferme avant de
    // rendre le focus, sans quoi il tomberait sur la page entière.
    return () => {
      if (dialogue.open) dialogue.close();
      origine.focus({ preventScroll: true });
    };
  });
  return (
    <dialog
      ref={dialogue}
      class={styles.choix}
      closedby={props.apercu ? "any" : undefined}
      aria-labelledby={titre}
      onCancel={(e) => {
        e.preventDefault();
        props.renoncer();
      }}
    >
      <h2 id={titre} title={props.apercu ? props.titre : undefined}>
        {props.titre}
      </h2>
      {props.children}
      <button
        type="button"
        autofocus={props.apercu || props.prudent}
        aria-label={props.apercu ? fermeture() : undefined}
        title={props.apercu ? fermeture() : undefined}
        onClick={() => props.renoncer()}
      >
        <Show when={props.apercu} fallback={fermeture()}>
          <Icone nom="fermer" libelle={fermeture()} />
        </Show>
      </button>
    </dialog>
  );
}

/** Sélecteur de dossiers : ceux du compte ouvert, filtrables au clavier. */
export function ChoixDossier(props: {
  titre: string;
  aide: string;
  /** Dit pourquoi aucun dossier n’est proposé. */
  vide: string;
  dossiers: Dossier[];
  /** Catalogue du compte : il dit quel dossier porte un nom d’usage. */
  catalogue: Etat<Dossier[]>;
  /** Annonce, par exemple le refus du dossier choisi auparavant. */
  alerte?: string | false;
  choisir: (dossier: number) => void;
  renoncer: () => void;
}) {
  const [filtre, filtrer] = createSignal("");
  const nom = (dossier: Dossier) => nomDossier(props.catalogue, dossier);
  const retenus = () =>
    props.dossiers.filter((dossier) =>
      normaliser(nom(dossier)).includes(normaliser(filtre())),
    );
  return (
    <Dialogue titre={props.titre} renoncer={props.renoncer}>
      <p>{props.aide}</p>
      <Show when={props.alerte}>
        <p role="alert">{props.alerte}</p>
      </Show>
      <Show when={props.dossiers.length} fallback={<p>{props.vide}</p>}>
        <input
          type="search"
          aria-label={t("destinationFilter")}
          placeholder={t("destinationFilter")}
          value={filtre()}
          onInput={(e) => filtrer(e.currentTarget.value)}
        />
        <Show
          when={retenus().length}
          fallback={<p role="status">{t("destinationNone")}</p>}
        >
          <ul>
            <For each={retenus()} keyed={(d) => d.id}>
              {(dossier) => (
                <li>
                  <button
                    type="button"
                    class={styles.choixDossier}
                    onClick={() => props.choisir(dossier().id)}
                  >
                    {nom(dossier())}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </Dialogue>
  );
}

/** Demande le dossier qui recevra les archives quand la messagerie n’en annonce aucun. */
export function ChoixArchives(props: {
  archives: Archives;
  catalogue: Etat<Dossier[]>;
  lancer: () => void;
}) {
  return (
    <ChoixDossier
      titre={t("archiveDestination")}
      aide={t("archiveDestinationHelp")}
      vide={t("archiveNoFolder")}
      dossiers={props.archives.candidats()}
      catalogue={props.catalogue}
      alerte={props.archives.echec() && t("archiveDestinationError")}
      choisir={(dossier) => void props.archives.choisir(dossier, props.lancer)}
      renoncer={() => props.archives.renoncer()}
    />
  );
}

/** Fait confirmer une action définitive en citant sa portée exacte. */
export function Confirmation(props: {
  titre: string;
  portee: string;
  confirmer: () => void;
  renoncer: () => void;
}) {
  return (
    <Dialogue titre={props.titre} renoncer={props.renoncer} prudent>
      <p>{props.portee}</p>
      <button
        type="button"
        class={styles.definitif}
        onClick={() => props.confirmer()}
      >
        {props.titre}
      </button>
    </Dialogue>
  );
}
