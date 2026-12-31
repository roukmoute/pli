import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  flush,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { IndiceTouche, raccourciDe } from "../clavier/barre-selection";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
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
import lecture from "./lecture.module.css";
import { ancrerMenu, Symbole } from "./MenuMessage";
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
/** Raccourci d’Archiver : celui de la sélection, celui du fil sous la lettre, ou aucun. */
function raccourciArchiver(barre: {
  raccourcis?: boolean;
  compacte?: boolean;
}) {
  if (barre.raccourcis) return "archiverSelection";
  return barre.compacte ? "archiverFil" : undefined;
}

/**
 * Sous la lettre, E archive le fil, comme un clic sur Archiver, hors de la Corbeille, des
 * Indésirables et des Archives.
 */
function lierArchivage(
  compacte: () => boolean | undefined,
  role: () => string | null | undefined,
  archiver: () => void,
) {
  const archivable = () =>
    role() !== "trash" && role() !== "junk" && role() !== "archive";
  onSettled(() =>
    compacte()
      ? clavier.lier("archiverFil", () => {
          if (archivable()) archiver();
        })
      : undefined,
  );
}

/**
 * Actions supplémentaires dépliées par « Plus ». Sous la lettre, elles forment un menu qui
 * se replie dès qu’une commande part, ou quand le focus le quitte, sauf vers « Plus ».
 */
function MenuPlus(props: {
  ouvert: boolean;
  deplier: (visible: boolean) => void;
  compacte?: boolean;
  raccourcis?: boolean;
  class?: string;
  children: JSX.Element;
}) {
  const fermer = () => props.deplier(false);
  let bascule!: HTMLButtonElement;
  let depliees!: HTMLFieldSetElement;
  createEffect(
    () => props.ouvert,
    (ouvert) => {
      if (ouvert && props.compacte)
        return ancrerMenu(depliees, bascule, fermer, "fil");
    },
  );
  // M déplie les actions supplémentaires et place le focus sur la première.
  onSettled(() =>
    clavier.lier("actions", () => {
      if (props.compacte) bascule.scrollIntoView?.({ block: "nearest" });
      props.deplier(true);
      flush();
      depliees.querySelector<HTMLElement>("button")?.focus();
    }),
  );
  // Échap les replie et rend le focus à « Plus ».
  function replier(e: KeyboardEvent) {
    if (e.defaultPrevented || !props.ouvert) return;
    if (e.key !== "Escape") {
      if (props.compacte) raccourciMenu(e, depliees);
      return;
    }
    e.preventDefault();
    fermer();
    bascule.focus();
  }
  return (
    <>
      <button
        ref={bascule}
        type="button"
        class={props.class}
        aria-label={t("more")}
        aria-expanded={props.ouvert ? "true" : "false"}
        aria-keyshortcuts="M"
        onClick={() => {
          if (props.compacte) bascule.focus({ preventScroll: true });
          props.deplier(!props.ouvert);
          flush();
        }}
        onKeyDown={replier}
      >
        <Show when={props.raccourcis || props.compacte} fallback={t("more")}>
          <Icone nom="plus" libelle={t("more")} />
          {t("more")}
          <IndiceTouche nom="actions" />
        </Show>
      </button>
      <Show when={props.ouvert}>
        <fieldset
          ref={depliees}
          aria-label={t("more")}
          tabindex={props.compacte ? -1 : undefined}
          class={
            props.compacte
              ? `${lecture.menuMessage} ${lecture.menuFil}`
              : layout.depliees
          }
          onKeyDown={replier}
          onClick={(e) => {
            if (
              props.compacte &&
              (e.target as Element).closest("button:not([aria-expanded]), a")
            )
              fermer();
          }}
          onFocusOut={(e) => {
            const vers = e.relatedTarget as Node | null;
            if (props.compacte && vers && vers !== bascule)
              if (!e.currentTarget.contains(vers)) fermer();
          }}
        >
          {props.children}
        </fieldset>
      </Show>
    </>
  );
}

// Seules les commandes présentes dans le menu ouvert ont un raccourci.
function raccourciMenu(e: KeyboardEvent, menu: HTMLFieldSetElement) {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.repeat) return;
  for (const bouton of menu.querySelectorAll<HTMLButtonElement>(
    "button[aria-keyshortcuts]",
  )) {
    if (bouton.getAttribute("aria-keyshortcuts") === e.key.toUpperCase()) {
      e.preventDefault();
      bouton.focus();
      bouton.click();
      return;
    }
  }
}

function ActionsFil(props: {
  transfert?: JSX.Element;
  classable: boolean;
  classement: JSX.Element;
  deplacer: JSX.Element;
  copier: JSX.Element;
  supprimer: JSX.Element;
  options?: JSX.Element;
}) {
  const [ouvert, montrer] = createSignal(false);
  return (
    <>
      <div class={lecture.principales}>
        {props.transfert}
        <Show when={props.classable} fallback={props.copier}>
          <button
            type="button"
            aria-expanded={ouvert() ? "true" : "false"}
            aria-label={t("classifyThread")}
            aria-keyshortcuts="B"
            onClick={() => montrer(!ouvert())}
          >
            <Symbole nom="etiquette" libelle={t("classifyThread")} />
            {t("classifyThread")}
          </button>
        </Show>
        {/* En changeant de rangée sur place, la Corbeille ne glisse pas sous le pointeur. */}
        <Show
          when={ouvert()}
          fallback={
            <>
              {props.deplacer}
              {props.supprimer}
            </>
          }
        >
          {props.classement}
        </Show>
      </div>
      <h3 class={lecture.optionsFil}>{t("threadOptions")}</h3>
      {props.options}
      <Show when={props.classable}>{props.copier}</Show>
    </>
  );
}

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
  /**
   * Barre compacte sous la lettre : Archiver porte E, Supprimer passe dans Plus, qui
   * présente les actions principales puis les autres options du fil.
   */
  compacte?: boolean;
  transfert?: JSX.Element;
  options?: JSX.Element;
}) {
  const [demande, demander] = createSignal<"confirmation" | "dossier">();
  const [plus, deplier] = createSignal(false);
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
  const supprimer = () => (
    <button
      type="button"
      class={props.class}
      onClick={() => partir("corbeille")}
      aria-label={t(libelles.corbeille[props.portee])}
      aria-keyshortcuts={props.compacte ? "T" : undefined}
      {...(props.raccourcis ? raccourciDe("supprimerSelection") : {})}
    >
      <Show
        when={props.raccourcis}
        fallback={
          <Show
            when={props.compacte}
            fallback={t(libelles.corbeille[props.portee])}
          >
            <Symbole nom="corbeille" libelle={t("trash")} />
            {t("trash")}
          </Show>
        }
      >
        <Icone nom="corbeille" libelle={t("trashSelection")} />
        {t("delete")}
        <IndiceTouche nom="supprimerSelection" />
      </Show>
    </button>
  );
  const rangement = (type: Rangement) => {
    const deplacer = type === "deplacer";
    const libelle = t(deplacer ? "move" : "copy");
    return (
      <button
        type="button"
        class={props.class}
        onClick={() => ranger(type)}
        aria-label={libelle}
        aria-keyshortcuts={props.compacte && deplacer ? "V" : undefined}
      >
        <Show when={props.compacte}>
          <Symbole nom={deplacer ? "envoi" : "copier"} libelle={libelle} />
        </Show>
        {libelle}
        {props.compacte && "…"}
      </button>
    );
  };
  const classement = () => (
    <Show when={listeDe(props.vue)}>
      {(liste) => (
        <CommandesClassement
          courrier={props.courrier}
          vue={liste()}
          cibles={props.cibles}
          adresses={expediteurs}
          apres={props.apres}
          tuiles={props.compacte}
          class={props.class}
        />
      )}
    </Show>
  );
  lierArchivage(
    () => props.compacte,
    role,
    () => props.courrier.archives.avecDestination(() => partir("archiver")),
  );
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
                raccourci={raccourciArchiver(props)}
                court={
                  props.compacte || props.raccourcis
                    ? t("archiveShort")
                    : undefined
                }
              />
            </Match>
          </Switch>
          <Show when={!props.compacte}>{supprimer()}</Show>
        </Match>
      </Switch>
      <MenuPlus
        ouvert={plus()}
        deplier={deplier}
        compacte={props.compacte}
        raccourcis={props.raccourcis}
        class={props.class}
      >
        <Show
          when={props.compacte}
          fallback={
            <>
              {rangement("deplacer")}
              {rangement("copier")}
            </>
          }
        >
          <ActionsFil
            transfert={props.transfert}
            classable={!!listeDe(props.vue)}
            classement={classement()}
            deplacer={rangement("deplacer")}
            copier={rangement("copier")}
            supprimer={<Show when={role() !== "trash"}>{supprimer()}</Show>}
            options={props.options}
          />
        </Show>
        <Show when={versIndesirables()}>
          <button
            type="button"
            class={props.class}
            onClick={() => partir("vers_indesirables")}
          >
            <Show when={props.compacte}>
              <Symbole nom="indesirables" libelle={t("moveToJunk")} />
            </Show>
            {t("moveToJunk")}
          </button>
        </Show>
        <Show when={!props.compacte}>{classement()}</Show>
      </MenuPlus>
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
