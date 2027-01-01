import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { creerMenu } from "../components/menu";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { basculerAppareil } from "../sync/cache";
import {
  choisirReception,
  memoriserPage,
  ouvrirDansBoite,
  receptionDeLOnglet,
} from "../sync/onglet";
import { PILES } from "../sync/piles";
import { type BoiteLiee, lireSession } from "../sync/session";
import styles from "./acces-boites.module.css";
import type { creerSuiviBoites } from "./BandeauAbsence";
import cadre from "./courrier.module.css";
import { ETIQUETTE_MODIFIEE, EtiquetteCompte } from "./Etiquettes";

interface Props {
  compte: number;
  adresse: string;
  plusieurs?: boolean;
  listeReunie: boolean;
  suivi: ReturnType<typeof creerSuiviBoites>;
  conserver: () => Promise<string | undefined>;
}

/** L’avatar seul ouvre les réglages. Une chaîne signale les boîtes liées. */
export function AccesBoites(props: Props) {
  const lieu = useLocation<{ retour?: string }>();
  const naviguer = useNavigate();
  const menu = creerMenu();
  onSettled(() => {
    const relire = props.suivi.relire;
    window.addEventListener(ETIQUETTE_MODIFIEE, relire);
    return () => window.removeEventListener(ETIQUETTE_MODIFIEE, relire);
  });
  const toutes = () => props.listeReunie && receptionDeLOnglet() === "toutes";
  const portee = () => (toutes() ? t("allMailboxes") : props.adresse);
  let bouton!: HTMLButtonElement;
  function reglages(e: MouseEvent) {
    e.preventDefault();
    menu.fermer();
    if (lieu.pathname === "/compte") return;
    const page = { chemin: lieu.pathname, retour: lieu.state?.retour };
    naviguer("/compte", { state: { retour: lieu.pathname, page } });
  }
  function replier() {
    menu.fermer();
    bouton.focus({ preventScroll: true });
  }
  // Les raccourcis de la liste de fils ne doivent pas agir derrière le menu.
  function clavier(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    if (!menu.ouvert()) return;
    e.stopPropagation();
    menu.clavier(e);
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const choix = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, a"),
    );
    const index = choix.indexOf(e.target as HTMLElement);
    const suivant = index + (e.key === "ArrowDown" ? 1 : -1);
    choix[(suivant + choix.length) % choix.length].focus();
  }
  createEffect(
    () => lieu.pathname,
    () => {
      menu.fermer();
    },
  );
  return (
    <Show
      when={props.plusieurs}
      fallback={
        <a href="/compte" class={cadre.compte} onClick={reglages}>
          <span aria-hidden="true">
            <Avatar nom={props.adresse} />
          </span>
          <span class={cadre.adresse}>{props.adresse}</span>
        </a>
      }
    >
      <fieldset
        aria-label={t("mailboxesTitle")}
        class={cadre.compte}
        onFocusOut={menu.quitter}
        onKeyDown={clavier}
      >
        <button
          type="button"
          class={styles.declencheur}
          ref={(element) => {
            bouton = element;
            menu.bouton(element);
          }}
          aria-expanded={menu.ouvert() ? "true" : "false"}
          aria-controls={menu.ouvert() ? "menu-boites" : undefined}
          aria-label={`${t("mailboxesTitle")} · ${portee()}`}
          title={`${t("showMailFrom")} ${portee()}`}
          onClick={() => {
            bouton.focus({ preventScroll: true });
            menu.basculer();
          }}
        >
          <span aria-hidden="true">
            <Icone nom="lien" libelle={t("mailboxesTitle")} />
            <Avatar nom={props.adresse} />
          </span>
        </button>
        <Show when={menu.ouvert()}>
          <Panneau
            {...props}
            bouton={bouton}
            toutes={toutes()}
            fermer={menu.fermer}
            replier={replier}
            reglages={reglages}
          />
        </Show>
      </fieldset>
    </Show>
  );
}

function Panneau(
  props: Props & {
    bouton: HTMLButtonElement;
    toutes: boolean;
    fermer: () => void;
    replier: () => void;
    reglages: (e: MouseEvent) => void;
  },
) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  const [erreur, signaler] = createSignal("");
  const [occupe, patienter] = createSignal(false);
  let panneau!: HTMLElement;
  let present = true;
  const boites = props.suivi.boites;
  const courante = () => (props.toutes ? undefined : props.compte);

  function ailleurs(e: Event) {
    const cible = e.target as Node;
    if (!panneau.contains(cible) && !props.bouton.contains(cible))
      props.fermer();
  }
  onSettled(() => {
    props.suivi.assurer();
    document.addEventListener("pointerdown", ailleurs, true);
    window.addEventListener("blur", props.fermer);
    return () => {
      present = false;
      document.removeEventListener("pointerdown", ailleurs, true);
      window.removeEventListener("blur", props.fermer);
    };
  });

  // Depuis un fil ou un réglage, ouvrir la Réception de la boîte choisie.
  // Une liste réunissable garde son chemin et son mode de lecture.
  function destination(toutes: boolean) {
    // Les fichiers appartiennent à une seule boîte. Conserver l’onglet sans les filtres privés.
    if (
      !toutes &&
      ["/fichiers", "/fichiers/mes-fichiers"].includes(lieu.pathname)
    )
      return lieu.pathname;
    if (!props.listeReunie || ["/", "/reception"].includes(lieu.pathname))
      return toutes ? "/reception" : "/reception/boite";
    if (lieu.pathname === "/recherche") {
      const criteres = new URLSearchParams(lieu.search);
      criteres.delete("boite");
      return `/recherche?${criteres}`;
    }
    if (
      lieu.pathname === PILES[0].chemin &&
      new URLSearchParams(lieu.search).has("liste")
    )
      return `${lieu.pathname}?liste`;
    return lieu.pathname;
  }
  async function choisir(id?: number) {
    if (occupe()) return;
    const toutes = id === undefined;
    if (id === courante()) return props.replier();
    const chemin = destination(toutes);
    const portee = toutes ? "toutes" : "filtre";
    if (toutes || id === props.compte) {
      props.replier();
      choisirReception(portee);
      if (chemin.split("?")[0] !== lieu.pathname) naviguer(chemin);
      return;
    }
    patienter(true);
    signaler("");
    try {
      const session = await lireSession(id);
      const obstacle = await props.conserver();
      if (obstacle) {
        signaler(obstacle);
        return;
      }
      if (!present) return;
      await basculerAppareil(session);
      if (!present) return;
      memoriserPage(props.compte);
      choisirReception(portee);
      ouvrirDansBoite(id, chemin);
      props.fermer();
    } catch {
      signaler(t("mailboxUnavailable"));
    } finally {
      patienter(false);
    }
  }

  return (
    <nav
      ref={panneau}
      id="menu-boites"
      class={styles.menu}
      aria-label={t("showMailFrom")}
    >
      <strong>{t("showMailFrom")}</strong>
      <Choix
        actif={props.toutes}
        adresse={t("allMailboxes")}
        occupe={occupe()}
        choisir={() => void choisir()}
      />
      <For each={boites()}>
        {(boite) => (
          <Choix
            actif={boite.id === courante()}
            adresse={boite.adresse}
            boite={boite}
            occupe={occupe()}
            choisir={() => void choisir(boite.id)}
          />
        )}
      </For>
      <Show when={boites() === undefined}>
        <p role="status">{t("mailboxesLoading")}</p>
      </Show>
      <Show when={boites() === null}>
        <p role="alert">{t("mailboxesUnavailable")}</p>
        <button type="button" onClick={props.suivi.relire}>
          {t("retry")}
        </button>
      </Show>
      <Show when={erreur()}>
        <p role="alert">{erreur()}</p>
      </Show>
      <a href="/compte" onClick={props.reglages}>
        <span aria-hidden="true">
          <Icone nom="reglages" libelle={t("accountTitle")} />
        </span>
        {t("accountTitle")}
      </a>
    </nav>
  );
}

function Choix(props: {
  actif: boolean;
  adresse: string;
  boite?: BoiteLiee;
  occupe: boolean;
  choisir: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={props.actif ? "true" : undefined}
      disabled={props.occupe}
      onClick={props.choisir}
    >
      <IdentiteMenu boite={props.boite} adresse={props.adresse} />
      <Show when={props.actif}>
        <span aria-hidden="true" class={styles.coche}>
          <Icone nom="coche" libelle={props.adresse} />
        </span>
      </Show>
    </button>
  );
}

export function IdentiteMenu(props: { boite?: BoiteLiee; adresse: string }) {
  return (
    <>
      <Show
        when={props.boite}
        fallback={
          <span aria-hidden="true">
            <Icone nom="lien" libelle={props.adresse} />
          </span>
        }
      >
        {(boite) => (
          <span class={styles.repere} aria-hidden="true">
            <EtiquetteCompte boite={boite()} />
          </span>
        )}
      </Show>
      <bdi>{props.adresse}</bdi>
    </>
  );
}
