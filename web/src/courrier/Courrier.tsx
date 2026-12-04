import { createRouter, useLocation, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createSignal, onSettled, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Labels } from "../session/language";
import {
  type Courrier as CacheCourrier,
  creerCourrier,
  type Vue,
} from "../sync";
import type { CacheDisque } from "../sync/cache";
import { PILES } from "../sync/piles";
import { dossierDeVue } from "../sync/roles";
import { ChoixArchives } from "./Archives";
import EcranBrouillons from "./Brouillons";
import { AnnonceClassement } from "./Classement";
import styles from "./courrier.module.css";
import EcranFil from "./Fil";
import { Liste } from "./Liste";
import Menu from "./Menu";
import { nomDossier } from "./noms";
import { MessageSepare } from "./Original";
import { ChoixRangement } from "./Rangements";
import EspaceRedaction from "./Redaction";
import EcranTri from "./Tri";

interface Props {
  disque?: CacheDisque;
  compte: number;
  adresse: string;
  textes: Labels;
  fermer: (bouton: HTMLButtonElement) => Promise<void>;
  echec: boolean;
  /** Ouvre le fil suivant après une action sur le fil ouvert. Attend son réglage. */
  lectureEnSerie?: boolean;
}

function Dossier(props: { cache: CacheCourrier }) {
  const params = useParams<{ id: string }>();
  onSettled(() => {
    void props.cache.dossiers.charger();
  });
  return (
    <Show when={Number(params.id)} keyed>
      {(id) => {
        // Le titre reprend le nom sous lequel le menu a ouvert ce dossier.
        const titre = () => {
          const catalogue = props.cache.dossiers.etat();
          const dossier = dossierDeVue(catalogue, `dossier/${id}`);
          return dossier ? nomDossier(catalogue, dossier) : t("folders");
        };
        return (
          <Liste courrier={props.cache} vue={`dossier/${id}`} titre={titre()} />
        );
      }}
    </Show>
  );
}

function Barre(props: Props & { cache: CacheCourrier; children: JSX.Element }) {
  const [menu, ouvrirMenu] = createSignal(false);
  let declencheur!: HTMLButtonElement;
  let compte!: HTMLDetailsElement;
  function fermerMenu(rendreFocus: boolean) {
    ouvrirMenu(false);
    if (rendreFocus)
      queueMicrotask(() => declencheur.focus({ preventScroll: true }));
  }
  onSettled(() => {
    const raccourci = (e: KeyboardEvent) => {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.isComposing ||
        e.key.toLowerCase() !== "h"
      )
        return;
      if (
        e.target instanceof Element &&
        e.target.closest("input,textarea,select,[contenteditable=true]")
      )
        return;
      e.preventDefault();
      if (menu()) fermerMenu(true);
      else ouvrirMenu(true);
    };
    window.addEventListener("keydown", raccourci);
    return () => window.removeEventListener("keydown", raccourci);
  });
  return (
    <div class={styles.application}>
      <header class={styles.barre}>
        <div class={styles.marque}>
          <button
            class={styles.icone}
            type="button"
            disabled
            aria-label={t("search")}
          >
            <Icone nom="recherche" libelle={t("search")} />
          </button>
          <span>Pli</span>
        </div>
        <button
          ref={declencheur}
          type="button"
          class={styles.declencheur}
          aria-label={t("menu")}
          aria-expanded={menu() ? "true" : "false"}
          aria-haspopup="dialog"
          onClick={() => ouvrirMenu(true)}
        >
          <Icone nom="menu" libelle={t("menu")} />
          {t("menu")}
        </button>
        <details ref={compte} class={styles.compte}>
          <summary aria-label={props.adresse}>
            <span aria-hidden="true">
              <Avatar nom={props.adresse} />
            </span>
            <span class={styles.adresse}>{props.adresse}</span>
          </summary>
          <div class={styles.actionsCompte}>
            <a
              href="/historique-du-tri"
              onClick={() => {
                compte.open = false;
              }}
            >
              {t("screenHistory")}
            </a>
            <button
              type="button"
              onClick={(e) => void props.fermer(e.currentTarget)}
            >
              {props.textes.close}
            </button>
            <Show when={props.echec}>
              <p role="alert">{props.textes.offline}</p>
            </Show>
          </div>
        </details>
      </header>
      <Show when={props.cache.horsLigne()}>
        <p class={styles.horsLigne} role="status">
          {t("syncOffline")}
        </p>
      </Show>
      <Show when={props.disque?.sature()}>
        <p role="status">{t("cacheFull")}</p>
      </Show>
      {props.children}
      <Show when={menu()}>
        <Menu courrier={props.cache} fermer={fermerMenu} />
      </Show>
      <Show when={props.cache.rangements.demande()}>
        {(demande) => (
          <ChoixRangement courrier={props.cache} demande={demande()} />
        )}
      </Show>
      <AnnonceClassement courrier={props.cache} />
      <Show when={props.cache.archives.demande()}>
        {(demande) => (
          <ChoixArchives
            archives={props.cache.archives}
            catalogue={props.cache.dossiers.etat()}
            lancer={demande().lancer}
          />
        )}
      </Show>
    </div>
  );
}

export default function Courrier(props: Props) {
  const cache = creerCourrier(props.compte, props.lectureEnSerie, props.disque);
  onSettled(cache.direct);
  onSettled(cache.redactions.activer);
  const liste = (vue: Vue, titre: () => string) => () => (
    <Liste courrier={cache} vue={vue} titre={titre()} />
  );
  const Routeur = createRouter({
    routes: [
      {
        path: ["/", "/reception"],
        component: liste("reception", () => props.textes.inbox),
      },
      {
        path: "/message/:fil/:id",
        component: () => <MessageSepare cache={cache.lectures} />,
      },
      { path: "/flux", component: liste("flux", () => t("feed")) },
      {
        path: ["/fil/:fil", "/fil/:fil/message/:id"],
        component: () => <EcranFil courrier={cache} />,
      },
      {
        path: "/nouveaux-expediteurs",
        component: () => <EcranTri mode="attente" tri={cache.tri} />,
      },
      {
        path: "/historique-du-tri",
        component: () => <EcranTri mode="historique" tri={cache.tri} />,
      },
      {
        path: "/justificatifs",
        component: liste("justificatifs", () => t("paperTrail")),
      },
      { path: "/favoris", component: liste("favoris", () => t("favorites")) },
      ...PILES.map((p) => ({
        path: p.chemin,
        component: liste(p.marque, () => t(p.titre)),
      })),
      {
        path: "/dossier/:id",
        matchFilters: { id: /^[1-9]\d*$/ },
        component: () => <Dossier cache={cache} />,
      },
      {
        path: ["/ecrire", "/ecrire/:id"],
        component: () => null,
      },
      {
        path: "/brouillons",
        component: () => <EcranBrouillons courrier={cache} />,
      },
    ],
  });
  return (
    <Routeur>
      {(route) => {
        const lieu = useLocation();
        return (
          <Show
            when={lieu.pathname.startsWith("/message/")}
            fallback={
              <Barre {...props} cache={cache}>
                {route.children}
                <EspaceRedaction courrier={cache} />
              </Barre>
            }
          >
            {route.children}
          </Show>
        );
      }}
    </Routeur>
  );
}
