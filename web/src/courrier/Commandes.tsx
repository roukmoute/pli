import { createSignal, flush, Match, onSettled, Show, Switch } from "solid-js";
import { IndiceTouche, raccourciDe } from "../clavier/barre-selection";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { t } from "../i18n";
import type { Courrier, Vue } from "../sync";
import { filsDe } from "../sync/fenetre";
import type { Rangement } from "../sync/rangements";
import {
  aDesIndesirables,
  dossierDeVue,
  dossiersDeRestauration,
} from "../sync/roles";
import type { Depart } from "../sync/selection";
import { ChoixDossier, CommandeArchiver, Confirmation } from "./Archives";
import { annonceDepart } from "./annonces-departs";
import { CommandesClassement, listeDe } from "./Classement";
import layout from "./courrier.module.css";
import { nomDossier } from "./noms";

export type Portee = "selection" | "fil" | "message";

// Chaque commande dit sa portée : la sélection, le fil ou le message.
const libelles = {
  archiver: {
    selection: "archiveSelection",
    fil: "archiveThread",
    message: "archiveMessage",
  },
  corbeille: {
    selection: "trashSelection",
    fil: "trashThread",
    message: "trashMessage",
  },
  restaurer: {
    selection: "restoreSelection",
    fil: "restoreThread",
    message: "restoreMessage",
  },
} as const;

/** « 2 fils seront supprimés définitivement du dossier Corbeille. » */
export function porteeDefinitive(nombre: number, dossier: string) {
  const fils = t(nombre === 1 ? "deleteForeverOne" : "deleteForeverMany");
  return `${nombre} ${fils} ${dossier}.`;
}

/**
 * Commandes qui font quitter leur liste aux fils : archiver et supprimer, ou restaurer
 * et supprimer définitivement quand la vue est la Corbeille. Les Indésirables proposent
 * d’en sortir. Ailleurs, le groupe « Plus » y déplace : c’est un simple déplacement.
 */
export function CommandesDepart(props: {
  courrier: Courrier;
  vue: Vue;
  /** Fils visés au moment du geste. */
  cibles: () => string[];
  portee: Portee;
  /** Après le lancement : replace le focus ou quitte le fil ouvert. */
  apres: () => void;
  class?: string;
  /** Dans la barre de sélection, Archiver et Supprimer portent leur raccourci. */
  raccourcis?: boolean;
}) {
  const [demande, demander] = createSignal<"confirmation" | "dossier">();
  const [plus, deplier] = createSignal(false);
  let bascule!: HTMLButtonElement;
  let depliees: HTMLFieldSetElement | undefined;
  // M déplie les actions supplémentaires et place le focus sur la première.
  onSettled(() =>
    clavier.lier("actions", () => {
      deplier(true);
      flush();
      depliees?.querySelector<HTMLElement>("button")?.focus();
    }),
  );
  // Échap les replie et rend le focus à « Plus ».
  function replier(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || !plus()) return;
    e.preventDefault();
    deplier(false);
    bascule.focus();
  }
  const dossier = () => dossierDeVue(props.courrier.dossiers.etat(), props.vue);
  const role = () => dossier()?.role;
  const entree = () => props.courrier.obtenirVue(props.vue);
  const versIndesirables = () =>
    role() !== "junk" &&
    role() !== "trash" &&
    aDesIndesirables(props.courrier.dossiers.etat());

  // Expéditeur de chaque fil visé, quand la liste chargée le connaît.
  const expediteurs = () => {
    const cibles = new Set(props.cibles());
    const page = entree().source.valeur();
    return page
      ? filsDe(page)
          .filter((fil) => cibles.has(fil.id))
          .map((fil) => fil.expediteur.adresse)
      : [];
  };

  function partir(type: Depart, arrivee?: number) {
    demander(undefined);
    const cibles = props.cibles();
    void entree().selection.partir(type, cibles, arrivee);
    // Les fils quittent la liste dès le geste : l’annonce le dit à qui ne la voit pas.
    if (cibles.length) annonces.annoncer(annonceDepart(type, cibles.length));
    props.apres();
  }
  function restaurer() {
    const cibles = new Set(props.cibles());
    const page = entree().source.valeur();
    // Un fil sans dossier d’origine attend que l’utilisateur dise où le remettre.
    const inconnue =
      page &&
      filsDe(page).some((fil) => cibles.has(fil.id) && fil.sans_origine);
    if (inconnue) demander("dossier");
    else partir("restaurer");
  }
  // Déplacer et Copier demandent ensuite leur dossier dans le sélecteur.
  function ranger(type: Rangement) {
    deplier(false);
    const rangements = props.courrier.rangements;
    rangements.proposer(type, props.vue, props.cibles(), props.apres);
  }
  return (
    <>
      <Switch>
        <Match when={role() === "trash"}>
          <button type="button" class={props.class} onClick={restaurer}>
            {t(libelles.restaurer[props.portee])}
          </button>
          <button
            type="button"
            class={props.class}
            onClick={() => demander("confirmation")}
          >
            {t("deleteForever")}
          </button>
        </Match>
        <Match when={true}>
          <Switch>
            <Match when={role() === "junk"}>
              <button
                type="button"
                class={props.class}
                onClick={() => partir("sortir_des_indesirables")}
              >
                {t("notJunk")}
              </button>
            </Match>
            <Match when={role() !== "archive"}>
              <CommandeArchiver
                class={props.class}
                archives={props.courrier.archives}
                lancer={() =>
                  props.courrier.archives.avecDestination(() =>
                    partir("archiver"),
                  )
                }
                libelle={t(libelles.archiver[props.portee])}
                raccourci={props.raccourcis}
              />
            </Match>
          </Switch>
          <button
            type="button"
            class={props.class}
            onClick={() => partir("corbeille")}
            {...(props.raccourcis ? raccourciDe("supprimerSelection") : {})}
          >
            {t(libelles.corbeille[props.portee])}
            <Show when={props.raccourcis}>
              <IndiceTouche nom="supprimerSelection" />
            </Show>
          </button>
        </Match>
      </Switch>
      <button
        ref={bascule}
        type="button"
        class={props.class}
        aria-expanded={plus() ? "true" : "false"}
        aria-keyshortcuts="M"
        onClick={() => deplier(!plus())}
        onKeyDown={replier}
      >
        {t("more")}
        <Show when={props.raccourcis}>
          <IndiceTouche nom="actions" />
        </Show>
      </button>
      <Show when={plus()}>
        <fieldset
          ref={depliees}
          aria-label={t("more")}
          class={layout.depliees}
          onKeyDown={replier}
        >
          <button
            type="button"
            class={props.class}
            onClick={() => ranger("deplacer")}
          >
            {t("move")}
          </button>
          <button
            type="button"
            class={props.class}
            onClick={() => ranger("copier")}
          >
            {t("copy")}
          </button>
          <Show when={versIndesirables()}>
            <button
              type="button"
              class={props.class}
              onClick={() => partir("vers_indesirables")}
            >
              {t("moveToJunk")}
            </button>
          </Show>
          <Show when={listeDe(props.vue)}>
            {(liste) => (
              <CommandesClassement
                courrier={props.courrier}
                vue={liste()}
                cibles={props.cibles}
                adresses={expediteurs}
                apres={props.apres}
                class={props.class}
              />
            )}
          </Show>
        </fieldset>
      </Show>
      <Show when={demande() === "confirmation" && dossier()}>
        {(corbeille) => (
          <Confirmation
            titre={t("deleteForever")}
            portee={porteeDefinitive(
              props.cibles().length,
              nomDossier(props.courrier.dossiers.etat(), corbeille()),
            )}
            confirmer={() => partir("supprimer_definitivement")}
            renoncer={() => demander(undefined)}
          />
        )}
      </Show>
      <Show when={demande() === "dossier"}>
        <ChoixDossier
          titre={t("restoreDestination")}
          aide={t("restoreDestinationHelp")}
          vide={t("restoreNoFolder")}
          dossiers={dossiersDeRestauration(props.courrier.dossiers.etat())}
          catalogue={props.courrier.dossiers.etat()}
          choisir={(arrivee) => partir("restaurer", arrivee)}
          renoncer={() => demander(undefined)}
        />
      </Show>
    </>
  );
}
