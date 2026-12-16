import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { lierLignes } from "../clavier/lignes";
import { clavier } from "../clavier/raccourcis";
import { t } from "../i18n";
import type { Courrier, Vue } from "../sync";
import { cheminVue, PILES } from "../sync/piles";
import {
  aDesMots,
  type Couverture,
  cheminDesResultats,
  cheminDuResultat,
  cherchable,
  creerRecherche,
  type Demande,
  demandeDesResultats,
  type EtatRecherche,
  type PageRecherche,
  type Perimetre,
  type Recherche,
  type Resultat,
} from "../sync/recherche";
import { dossierDeVue } from "../sync/roles";
import styles from "./courrier.module.css";
import { dates } from "./Ligne";
import { nomDossier } from "./noms";
import {
  AucunResultat,
  CriteresActifs,
  PanneauAvance,
} from "./RechercheAvancee";

/** Fils de la première liste, sous le champ. */
const COURTE = 5;
/** Attente après la dernière frappe avant de chercher. */
const DELAI = 250;
const NOMS = {
  reception: "inbox",
  flux: "feed",
  justificatifs: "paperTrail",
  favoris: "favorites",
  tri: "screener",
  tout: "searchEverywhere",
} as const;

/** Nom du périmètre, tel que le menu le montre. */
export function nomPerimetre(perimetre: Perimetre, courrier: Courrier) {
  const pile = PILES.find((p) => p.marque === perimetre);
  if (pile) return t(pile.titre);
  if (!perimetre.startsWith("dossier/"))
    return t(NOMS[perimetre as keyof typeof NOMS]);
  const catalogue = courrier.dossiers.etat();
  const dossier = dossierDeVue(catalogue, perimetre);
  return dossier ? nomDossier(catalogue, dossier) : t("folders");
}

/** Vue dans laquelle le fil d’un résultat s’ouvre : ni le tri ni tous les dossiers. */
function origineDe(perimetre: Perimetre): Vue | undefined {
  return perimetre === "tri" || perimetre === "tout" ? undefined : perimetre;
}

/** Nom du dossier d’un résultat, quand le périmètre en couvre plusieurs. */
function nommerDossier(courrier: Courrier, demande: Demande, dossier: number) {
  if (demande.perimetre !== "tout" && !demande.sousDossiers) return undefined;
  const catalogue = courrier.dossiers.etat();
  const trouve = dossierDeVue(catalogue, `dossier/${dossier}`);
  return trouve && nomDossier(catalogue, trouve);
}

function pret(etat: EtatRecherche) {
  return etat.statut === "pret" ? etat : undefined;
}

function LigneResultat(props: {
  resultat: Resultat;
  complete?: boolean;
  dossier?: string;
  ouvrir: () => void;
}) {
  const date = () => new Date(props.resultat.date * 1000);
  const expediteur = () => props.resultat.expediteur;
  return (
    <li>
      <button
        type="button"
        class={styles.resultat}
        data-resultat={props.resultat.fil}
        data-non-lu={props.resultat.non_lu ? "oui" : undefined}
        onClick={() => props.ouvrir()}
      >
        <span class={styles.sr}>
          {t(props.resultat.non_lu ? "unread" : "read")}
        </span>
        <span class={styles.correspondant}>
          {expediteur().nom || expediteur().adresse || t("unknownSender")}
        </span>
        <span class={styles.objet}>
          {props.resultat.objet || t("noSubject")}
        </span>
        <Show when={props.complete}>
          <span class={styles.extrait}>{props.resultat.extrait}</span>
        </Show>
        <span class={styles.reperesResultat}>
          <Show when={props.dossier}>
            {(dossier) => <span>{dossier()}</span>}
          </Show>
          <Show when={props.resultat.trouvees > 1}>
            <span>
              {props.resultat.trouvees} {t("searchFound")}
            </span>
          </Show>
          <Show when={props.resultat.tri}>
            {(tri) => (
              <span class={styles.badgeTri}>
                {t(tri() === "refuse" ? "searchRefused" : "searchPending")}
              </span>
            )}
          </Show>
        </span>
        <time class={styles.date} datetime={date().toISOString()}>
          {dates().format(date())}
        </time>
      </button>
    </li>
  );
}

/**
 * Un index incomplet annonce ce qui manque encore à la recherche et propose de la
 * poursuivre en ligne. La réponse de la messagerie se dit ensuite.
 */
function NoteCouverture(props: {
  couverture: Couverture;
  enLigne: PageRecherche["en_ligne"];
  poursuivre: () => void;
}) {
  const textes = () => props.couverture.textes < props.couverture.lettres;
  const partiel = () => props.couverture.import_en_cours || textes();
  return (
    <>
      <Show when={partiel()}>
        <p class={styles.couverture} role="note">
          <Show when={props.couverture.import_en_cours}>
            {t("searchImporting")}{" "}
          </Show>
          <Show when={textes()}>
            {t("searchTexts")} {props.couverture.textes}/
            {props.couverture.lettres}.
          </Show>
        </p>
      </Show>
      <Switch>
        <Match when={props.enLigne === "complete"}>
          <p class={styles.couverture}>{t("searchOnlineDone")}</p>
        </Match>
        <Match when={props.enLigne === "indisponible"}>
          <div class={styles.actionsRecherche}>
            <p role="alert">{t("searchOnlineUnavailable")}</p>
            <button
              type="button"
              class={styles.boutonRecherche}
              onClick={() => props.poursuivre()}
            >
              {t("searchRetryOnline")}
            </button>
          </div>
        </Match>
        <Match when={partiel()}>
          <button
            type="button"
            class={styles.boutonRecherche}
            onClick={() => props.poursuivre()}
          >
            {t("searchContinueOnline")}
          </button>
        </Match>
      </Switch>
    </>
  );
}

/**
 * Résultats d’une recherche. « Aucun résultat » attend sa réponse ; la page complète
 * l’explique et propose de poursuivre en ligne un index incomplet.
 */
function Resultats(props: {
  recherche: Recherche;
  nom: string;
  complete?: {
    poursuivre: () => void;
    aucun: () => JSX.Element;
    dossier: (resultat: Resultat) => string | undefined;
  };
  ouvrir: (resultat: Resultat) => void;
}) {
  const etat = () => props.recherche.etat();
  return (
    <Switch>
      <Match when={etat().statut === "chargement"}>
        <p role="status">{t("searchLoading")}</p>
      </Match>
      <Match when={etat().statut === "erreur"}>
        <p role="alert">{t("searchError")}</p>
      </Match>
      <Match when={pret(etat())}>
        {(trouve) => (
          <>
            <Show when={props.complete}>
              {(complete) => (
                <NoteCouverture
                  couverture={trouve().page.couverture}
                  enLigne={trouve().page.en_ligne}
                  poursuivre={complete().poursuivre}
                />
              )}
            </Show>
            <Show
              when={trouve().page.resultats.length}
              fallback={
                <Show
                  when={props.complete}
                  fallback={
                    <p role="status" class={styles.vide}>
                      {t("searchNoResult")} {props.nom}.
                    </p>
                  }
                >
                  {(complete) => complete().aucun()}
                </Show>
              }
            >
              <ul class={styles.resultats} aria-label={t("searchResults")}>
                <For each={trouve().page.resultats} keyed={(r) => r.fil}>
                  {(resultat) => (
                    <LigneResultat
                      resultat={resultat()}
                      complete={Boolean(props.complete)}
                      dossier={props.complete?.dossier(resultat())}
                      ouvrir={() => props.ouvrir(resultat())}
                    />
                  )}
                </For>
              </ul>
            </Show>
          </>
        )}
      </Match>
    </Switch>
  );
}

/** Champ ouvert par la loupe : une première liste courte aide à reprendre un fil. */
export function RechercheRapide(props: {
  courrier: Courrier;
  perimetre: Perimetre;
  fermer: (rendreFocus: boolean) => void;
}) {
  const naviguer = useNavigate();
  const lieu = useLocation();
  const recherche = creerRecherche();
  const [saisie, saisir] = createSignal("");
  let champ!: HTMLInputElement;
  let minuterie: number | undefined;
  onSettled(() => {
    champ.focus();
    // Panneau ouvert, S ou / ramène le focus dans le champ.
    const retirer = clavier.lier("recherche", () => champ.focus());
    return () => {
      window.clearTimeout(minuterie);
      retirer();
    };
  });
  const nom = () => nomPerimetre(props.perimetre, props.courrier);
  function changer(valeur: string) {
    saisir(valeur);
    window.clearTimeout(minuterie);
    const requete = valeur.trim();
    if (!cherchable(requete)) {
      recherche.effacer();
      return;
    }
    const demande = {
      requete,
      perimetre: props.perimetre,
      tri: false,
      taille: COURTE,
    };
    minuterie = window.setTimeout(() => {
      void recherche.chercher(demande);
    }, DELAI);
  }
  function aller(chemin: string) {
    const retour = `${lieu.pathname}${lieu.search}`;
    props.fermer(false);
    naviguer(chemin, {
      state: { retour, origine: origineDe(props.perimetre) },
    });
  }
  function tout() {
    const requete = saisie().trim();
    if (!cherchable(requete)) return;
    const chemin = cheminDesResultats({
      requete,
      perimetre: props.perimetre,
      tri: false,
    });
    if (lieu.pathname !== "/recherche") return aller(chemin);
    // Depuis la page des résultats, la nouvelle recherche la remplace et garde la
    // vue d’où partait la première.
    props.fermer(false);
    naviguer(chemin, { replace: true, state: lieu.state });
  }
  return (
    <search
      class={styles.recherche}
      // Échap ferme le panneau depuis le champ comme depuis un résultat.
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        props.fermer(true);
      }}
    >
      <input
        ref={champ}
        type="search"
        class={styles.champRecherche}
        aria-label={`${t("searchIn")} ${nom()}`}
        placeholder={`${t("searchIn")} ${nom()}`}
        maxlength={256}
        value={saisie()}
        onInput={(e) => changer(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") tout();
        }}
      />
      <Resultats
        recherche={recherche}
        nom={nom()}
        ouvrir={(resultat) => aller(cheminDuResultat(resultat))}
      />
      <div class={styles.actionsRecherche}>
        <button
          type="button"
          class={styles.boutonRecherche}
          disabled={!cherchable(saisie())}
          onClick={tout}
        >
          {t("searchAll")}
        </button>
        <button
          type="button"
          class={styles.boutonRecherche}
          onClick={() => props.fermer(true)}
        >
          {t("searchClear")}
        </button>
      </div>
    </search>
  );
}

/** Écran rendu quand on efface une recherche ouverte directement. */
function retourDe(perimetre: Perimetre) {
  if (perimetre === "tri") return "/nouveaux-expediteurs";
  return cheminVue(perimetre === "tout" ? "reception" : perimetre);
}

function Suite(props: { recherche: Recherche }) {
  return (
    <Show when={pret(props.recherche.etat())}>
      {(trouve) => (
        <Show when={trouve().page.curseur_suivant}>
          <div class={styles.suite}>
            <button
              type="button"
              class={styles.suivants}
              aria-busy={trouve().suite === "en_cours" ? "true" : "false"}
              onClick={() => void props.recherche.suite()}
            >
              {t("searchMore")}
            </button>
            <Show when={trouve().suite === "echec"}>
              <p role="alert" class={styles.echecSuite}>
                {t("searchMoreError")}
              </p>
            </Show>
          </div>
        </Show>
      )}
    </Show>
  );
}

// Résultat ouvert depuis chaque page de résultats, et son rang. Au retour du fil, le
// focus le retrouve, prend sa place si le fil est parti, ou rejoint le titre.
const ouverts = new Map<string, { fil: string; rang: number }>();

/** Page de tous les résultats. Effacer la recherche rend la vue d’où elle part. */
export default function EcranRecherche(props: { courrier: Courrier }) {
  const lieu = useLocation<{ retour?: string; origine?: Vue }>();
  const naviguer = useNavigate();
  const recherche = creerRecherche();
  const demande = createMemo(() => demandeDesResultats(lieu.search));
  let champ: HTMLInputElement | undefined;
  let minuterie: number | undefined;
  createEffect(demande, (courante) => {
    if (champ && courante && champ.value.trim() !== courante.requete)
      champ.value = courante.requete;
    if (courante) void recherche.chercher(courante);
    else recherche.effacer();
  });
  onSettled(() => {
    void props.courrier.dossiers.charger();
    return () => window.clearTimeout(minuterie);
  });
  function changer(nouvelle: Demande) {
    naviguer(cheminDesResultats(nouvelle), {
      replace: true,
      state: lieu.state,
    });
  }
  function saisir(valeur: string, courante: Demande) {
    window.clearTimeout(minuterie);
    const nouvelle = { ...courante, requete: valeur.trim(), enLigne: false };
    // Vide, la saisie libre laisse chercher les champs du panneau.
    if (nouvelle.requete ? cherchable(nouvelle.requete) : aDesMots(nouvelle))
      minuterie = window.setTimeout(() => changer(nouvelle), DELAI);
  }
  function effacer(perimetre: Perimetre) {
    if (lieu.state?.retour) naviguer(-1);
    else naviguer(retourDe(perimetre), { replace: true });
  }
  function poursuivre(courante: Demande) {
    if (courante.enLigne) void recherche.chercher(courante);
    else changer({ ...courante, enLigne: true });
  }
  // L’index n’a pas encore tout le texte du périmètre : une fois ses résultats montrés, la
  // messagerie les complète d’office, sans attendre « Poursuivre en ligne ».
  createEffect(
    () => {
      const etat = pret(recherche.etat());
      const courante = demande();
      if (!etat || !courante || courante.enLigne) return undefined;
      const { couverture, en_ligne } = etat.page;
      const partiel =
        couverture.import_en_cours || couverture.textes < couverture.lettres;
      return partiel && en_ligne === null ? courante : undefined;
    },
    (courante) => {
      if (courante) poursuivre(courante);
    },
  );
  let zone!: HTMLElement;
  const affiches = () =>
    Array.from(zone.querySelectorAll<HTMLElement>("[data-resultat]"));
  function ouvrir(resultat: Resultat, perimetre: Perimetre) {
    ouverts.set(`${lieu.pathname}${lieu.search}`, {
      fil: resultat.fil,
      rang: affiches().findIndex((b) => b.dataset.resultat === resultat.fil),
    });
    naviguer(cheminDuResultat(resultat), {
      state: {
        retour: `${lieu.pathname}${lieu.search}`,
        origine: origineDe(perimetre),
      },
    });
  }
  // J, K et les flèches parcourent les résultats, comme les lignes d’une liste.
  onSettled(() => lierLignes(() => zone, "[data-resultat]"));
  createEffect(
    () => recherche.etat().statut === "pret",
    (prets) => {
      const chemin = `${lieu.pathname}${lieu.search}`;
      const repere = ouverts.get(chemin);
      if (!prets || !repere) return;
      ouverts.delete(chemin);
      const boutons = affiches();
      const cible =
        boutons.find((b) => b.dataset.resultat === repere.fil) ??
        boutons[repere.rang] ??
        boutons.at(-1) ??
        zone.querySelector<HTMLElement>("h1");
      cible?.focus({ preventScroll: true });
    },
  );
  return (
    <main ref={zone} class={styles.defilement}>
      <div class={styles.colonne}>
        <Show
          when={demande()}
          fallback={<p class={styles.vide}>{t("searchPrompt")}</p>}
        >
          {(courante) => {
            const nom = () =>
              nomPerimetre(courante().perimetre, props.courrier);
            const portee = () =>
              courante().sousDossiers
                ? `${nom()} ${t("searchAndSubfolders")}`
                : nom();
            return (
              <>
                <header class={styles.enteteListe}>
                  <h1 tabindex="-1">{t("searchResults")}</h1>
                  <button
                    type="button"
                    class={styles.suivants}
                    onClick={() => effacer(courante().perimetre)}
                  >
                    {t("searchClear")}
                  </button>
                </header>
                <div class={styles.filtresRecherche}>
                  <input
                    ref={(el) => {
                      champ = el;
                      el.value = courante().requete;
                    }}
                    type="search"
                    class={styles.champRecherche}
                    aria-label={`${t("searchIn")} ${nom()}`}
                    maxlength={256}
                    onInput={(e) => saisir(e.currentTarget.value, courante())}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={courante().tri}
                      onChange={(e) =>
                        changer({
                          ...courante(),
                          tri: e.currentTarget.checked,
                          enLigne: false,
                        })
                      }
                    />{" "}
                    {t("searchScreened")}
                  </label>
                </div>
                <CriteresActifs demande={courante()} changer={changer} />
                <PanneauAvance
                  demande={courante()}
                  courrier={props.courrier}
                  nommer={(perimetre) =>
                    nomPerimetre(perimetre, props.courrier)
                  }
                  appliquer={changer}
                />
                <Resultats
                  recherche={recherche}
                  nom={nom()}
                  complete={{
                    poursuivre: () => poursuivre(courante()),
                    aucun: () => (
                      <AucunResultat
                        demande={courante()}
                        portee={portee()}
                        changer={changer}
                      />
                    ),
                    dossier: (resultat) =>
                      nommerDossier(
                        props.courrier,
                        courante(),
                        resultat.dossier,
                      ),
                  }}
                  ouvrir={(resultat) => ouvrir(resultat, courante().perimetre)}
                />
                <Suite recherche={recherche} />
              </>
            );
          }}
        </Show>
      </div>
    </main>
  );
}
