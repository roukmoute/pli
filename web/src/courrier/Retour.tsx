import {
  browserHistory,
  type RouterHistory,
  useLocation,
  useNavigate,
} from "@solidjs/router";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { clavier } from "../clavier/raccourcis";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier } from "../sync";
import { CHEMIN_A_LA_SUITE, PILES } from "../sync/piles";
import { dossierDeVue } from "../sync/roles";
import styles from "./lecture.module.css";
import { nomDossier } from "./noms";

// Seule l’entrée du navigateur connaît le chemin de départ. Pas de pile parallèle,
// ni de copie des mots recherchés ou des identifiants de messages.
export function historiqueCourrier(compte: number) {
  const navigateur = browserHistory();
  const { init } = navigateur;
  function lire(): string | undefined {
    // browserHistory initialise l’état de chaque entrée avec sa profondeur.
    const { pliPrecedent: page, retour } = history.state;
    // Au changement de boîte, restaurerRetour reconstitue les deux entrées.
    if (!page) return retour;
    if (page.compte === compte) return page.chemin;
  }
  const [precedent, retenir] = createSignal(lire());
  const historique: RouterHistory = {
    ...navigateur,
    set(entree) {
      // Un brouillon reçoit son identifiant et une recherche change de filtres
      // sur place. Leur bouton doit toujours revenir à la page d’origine.
      const replace =
        entree.replace ||
        entree.value === location.pathname + location.search + location.hash;
      const chemin = replace
        ? lire()
        : location.pathname.replace(/^\/(fil|ecrire)\/.*/, "/$1");
      navigateur.set({
        ...entree,
        replace,
        state: {
          ...(entree.state as object),
          pliPrecedent: { compte, chemin },
        },
      });
      retenir(chemin);
    },
    init:
      init &&
      ((changer) =>
        init((entree) => {
          retenir(lire());
          changer(entree);
        })),
  };
  return { historique, precedent };
}

const noms: Record<string, CleLibelle> = {
  "/": "inbox",
  "/reception": "inbox",
  "/reception/boite": "inbox",
  "/flux": "feed",
  "/justificatifs": "paperTrail",
  "/favoris": "favorites",
  "/remontees": "willBubbleUp",
  [CHEMIN_A_LA_SUITE]: "replyLater",
  "/nouveaux-expediteurs": "screener",
  "/historique-du-tri": "screenHistory",
  "/workflows": "allWorkflows",
  "/clips": "clips",
  "/fichiers": "files",
  "/fichiers/mes-fichiers": "files",
  "/brouillons": "drafts",
  "/envois": "sends",
  "/ecrire": "compose",
  "/recherche": "searchResults",
  "/compte": "recyclingAccount",
  "/formation": "trainingRow",
  "/recyclage": "recycling",
  "/recyclage/presentation": "recyclingRow",
  "/reglages": "settings",
  "/regles": "rules",
  "/absence": "absenceTitle",
};
for (const pile of PILES) noms[pile.chemin] = pile.titre;

export default function Retour(props: {
  precedent?: string;
  dossiers: Courrier["dossiers"];
  lecture: boolean;
}) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  const visible = () =>
    props.precedent || !["/", "/reception"].includes(lieu.pathname);
  function revenir() {
    if (props.precedent) naviguer(-1);
    else naviguer("/reception", { replace: true });
  }
  const destination = createMemo(() => {
    const chemin = (props.precedent || "/reception").split("?")[0];
    if (chemin.startsWith("/dossier/")) {
      const catalogue = props.dossiers.etat();
      const dossier = dossierDeVue(catalogue, chemin.slice(1));
      return dossier ? nomDossier(catalogue, dossier) : t("folders");
    }
    if (chemin.startsWith("/workflows/")) return t("workflow");
    return t(noms[chemin] || "back");
  });
  const libelle = createMemo(() =>
    destination() === t("back") ? t("back") : `${t("back")} · ${destination()}`,
  );
  // Échap conserve son rôle en lecture. Dans une liste il annule la sélection.
  createEffect(
    () => props.lecture,
    (lecture) => {
      if (lecture) return clavier.lier("retour", revenir);
    },
  );
  return (
    <Show when={visible()}>
      <button
        type="button"
        class={styles.retour}
        aria-keyshortcuts={props.lecture ? "Escape" : undefined}
        aria-label={libelle()}
        title={libelle()}
        onClick={revenir}
      >
        <span aria-hidden="true">
          <Icone nom="chevron" libelle={t("back")} />
        </span>
        <span>{destination()}</span>
      </button>
    </Show>
  );
}
