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
import { Icone } from "../icons/Icone";
import type { Courrier, Vue } from "../sync";
import { basculerAppareil } from "../sync/cache";
import { cheminVue, PILES } from "../sync/piles";
import {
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
  reunionPartielle,
  saisieDesResultats,
} from "../sync/recherche";
import {
  appliquerEnsemble,
  lecteurRecherche,
  reunissable,
} from "../sync/recherche-reunie";
import { dossierDeVue } from "../sync/roles";
import {
  creerLotRecherche,
  type LotRecherche,
} from "../sync/selection-recherche";
import { lireSession } from "../sync/session";
import { BarreRecherche } from "./BarreRecherche";
import { Correspondants, motsVisibles, Passage } from "./Correspondances";
import styles from "./courrier.module.css";
import { DateCourrier } from "./DateCourrier";
import { EtiquetteCompte } from "./Etiquettes";
import { parBoite } from "./Flux";
import { cliquerLigne, Portrait, sansSurlignage } from "./Ligne";
import { nomDossier } from "./noms";
import { creerPassages } from "./passages";
import {
  AucunResultat,
  CriteresActifs,
  PanneauAvance,
} from "./RechercheAvancee";
import vue from "./recherche.module.css";
import { Pastilles } from "./workflows/Suivi";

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
function nommerDossier(
  courrier: Courrier,
  demande: Demande,
  resultat: Resultat,
) {
  const { source, dossier } = resultat;
  if (source && source.boite.id !== courrier.compte) return undefined;
  if (demande.perimetre !== "tout" && !demande.sousDossiers) return undefined;
  const catalogue = courrier.dossiers.etat();
  const trouve = dossierDeVue(catalogue, `dossier/${dossier}`);
  return trouve && nomDossier(catalogue, trouve);
}

function pret(etat: EtatRecherche) {
  return etat.statut === "pret" ? etat : undefined;
}

type Passages = (compte: number) => ReturnType<typeof creerPassages>;

function LigneResultat(props: {
  resultat: Resultat;
  compte: number;
  passages?: Passages;
  complete?: boolean;
  lot?: LotRecherche;
  mots: string[];
  dossier?: string;
  ouvrir: () => void;
}) {
  let ligne!: HTMLButtonElement;
  const [passage, afficher] = createSignal<string>();
  const extrait = () => passage() || props.resultat.extrait;
  createEffect(
    () => {
      if (!props.resultat.distant || !props.passages) return;
      const compte = props.resultat.source?.boite.id || props.compte;
      return { lire: props.passages(compte), message: props.resultat.message };
    },
    (cible) => {
      afficher(undefined);
      return cible?.lire(ligne, cible.message, afficher);
    },
  );
  const expediteur = () => props.resultat.expediteur;
  const nom = () =>
    expediteur().nom || expediteur().adresse || t("unknownSender");
  const objet = () => props.resultat.objet || t("noSubject");
  return (
    <li
      class={props.complete ? vue.rangee : undefined}
      data-choisi={
        props.lot?.selection.choisis().has(props.resultat.fil)
          ? "oui"
          : undefined
      }
    >
      <Show when={props.lot}>
        {(lot) => (
          <span
            class={vue.avatar}
            data-teinte={(expediteur().adresse || nom()).charCodeAt(0) % 4}
          >
            <Portrait
              fil={{
                id: props.resultat.fil,
                expediteur: expediteur(),
                objet: props.resultat.objet,
              }}
              selection={lot().selection}
              disabled={!lot().disponible()}
            />
          </span>
        )}
      </Show>
      <button
        ref={ligne}
        type="button"
        class={props.complete ? vue.ligne : styles.resultat}
        data-resultat={props.resultat.fil}
        data-non-lu={props.resultat.non_lu ? "oui" : undefined}
        data-fil={props.complete ? props.resultat.fil : undefined}
        onMouseDown={sansSurlignage}
        onClick={(e) =>
          cliquerLigne(
            e,
            props.resultat.fil,
            props.lot?.selection,
            props.ouvrir,
          )
        }
      >
        <span class={styles.sr}>
          {t(props.resultat.non_lu ? "unread" : "read")}
        </span>
        <Show
          when={props.complete}
          fallback={
            <>
              <span class={styles.correspondant}>{nom()}</span>
              <span class={styles.objet}>{objet()}</span>
            </>
          }
        >
          <span class={vue.objet}>
            <Passage texte={objet()} mots={props.mots} />
          </span>
          <span class={vue.resume}>
            <Pastilles
              fil={props.resultat.fil}
              reunie={Boolean(props.resultat.source)}
            />
            <span title={expediteur().adresse || undefined}>
              <Passage texte={nom()} mots={props.mots} />
            </span>
            <Show when={extrait()}>
              {" – "}
              <span>
                <Passage texte={extrait()} mots={props.mots} />
              </span>
            </Show>
          </span>
        </Show>
        <span class={props.complete ? vue.reperes : styles.reperesResultat}>
          <Show when={props.resultat.source}>
            {(source) => <EtiquetteCompte boite={source().boite} />}
          </Show>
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
          <Show when={props.resultat.distant}>
            <span title={t("searchRemoteHint")}>{t("searchRemote")}</span>
          </Show>
        </span>
        <DateCourrier
          class={props.complete ? vue.date : styles.date}
          instant={props.resultat.date}
        />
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
  partielle: boolean;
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
            <p role="alert">
              {t(
                props.partielle
                  ? "searchOnlinePartial"
                  : "searchOnlineUnavailable",
              )}
            </p>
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
  courrier: Courrier;
  passages?: Passages;
  nom: string;
  complete?: {
    lot: LotRecherche;
    poursuivre: () => void;
    filtrer: (demande: Demande) => void;
    aucun: () => JSX.Element;
    dossier: (resultat: Resultat) => string | undefined;
  };
  ouvrir: (resultat: Resultat) => void;
}) {
  const etat = () => props.recherche.etat();
  const [erreur, signaler] = createSignal("");
  let presente = true;
  onSettled(() => () => {
    presente = false;
  });
  async function ouvrir(resultat: Resultat) {
    const compte = resultat.source?.boite.id;
    if (!compte || compte === props.courrier.compte)
      return props.ouvrir(resultat);
    const depart = etat();
    signaler("");
    try {
      const session = await lireSession(compte);
      const obstacle = await props.courrier.redactions.avantChangement();
      if (obstacle) return signaler(obstacle);
      if (!presente || depart !== etat()) return;
      await basculerAppareil(session);
      if (!presente || depart !== etat()) return;
      // Recharger le courrier de la boîte cible sans perdre l’entrée de recherche
      // ni enregistrer les mots saisis dans les préférences d’une autre boîte.
      const retour = location.pathname + location.search;
      history.pushState(
        { retour, pliRetourBoite: compte },
        "",
        `${cheminDuResultat(resultat)}?boite=${compte}`,
      );
      location.reload();
    } catch {
      signaler(t("mailboxUnavailable"));
    }
  }
  const mots = createMemo(() => {
    const trouve = pret(etat());
    return trouve ? motsVisibles(trouve.demande) : [];
  });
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
            <Show when={erreur()}>
              <p role="alert">{erreur()}</p>
            </Show>
            <Show when={props.complete}>
              {(complete) => (
                <>
                  <Correspondants
                    demande={trouve().demande}
                    resultats={trouve().page.resultats}
                    mots={mots()}
                    filtrer={complete().filtrer}
                  />
                  <Show
                    when={trouve().page.resultats.length > 0 && complete().lot}
                    fallback={<h2>{t("searchMessages")}</h2>}
                  >
                    {(lot) => (
                      <BarreRecherche
                        lot={lot()}
                        courrier={props.courrier}
                        demande={trouve().demande}
                        page={trouve().page}
                      />
                    )}
                  </Show>
                  <Show when={trouve().complement}>
                    <p role="status" class={vue.verification}>
                      {t("searchChecking")}
                    </p>
                  </Show>
                </>
              )}
            </Show>
            <Show
              when={trouve().page.resultats.length || trouve().complement}
              fallback={
                <Show
                  when={props.complete}
                  fallback={
                    <p role="status" class={styles.vide}>
                      {t("searchNoResult")} {props.nom}.
                    </p>
                  }
                >
                  {(complete) => (
                    <Show when={!reunionPartielle(trouve().page)}>
                      {complete().aucun()}
                    </Show>
                  )}
                </Show>
              }
            >
              <ul class={styles.resultats} aria-label={t("searchResults")}>
                <For each={trouve().page.resultats} keyed={(r) => r.fil}>
                  {(resultat) => (
                    <LigneResultat
                      resultat={resultat()}
                      compte={props.courrier.compte}
                      passages={props.passages}
                      mots={mots()}
                      complete={Boolean(props.complete)}
                      lot={props.complete?.lot}
                      dossier={props.complete?.dossier(resultat())}
                      ouvrir={() => void ouvrir(resultat())}
                    />
                  )}
                </For>
              </ul>
            </Show>
            <Show when={props.complete}>
              {(complete) => (
                <Show when={!trouve().complement}>
                  <Suite
                    recherche={props.recherche}
                    occupe={Boolean(complete().lot.travail())}
                  />
                  <section
                    class={vue.couverture}
                    aria-label={t("searchDetails")}
                  >
                    <NoteCouverture
                      couverture={trouve().page.couverture}
                      enLigne={trouve().page.en_ligne}
                      partielle={reunionPartielle(trouve().page)}
                      poursuivre={complete().poursuivre}
                    />
                  </section>
                </Show>
              )}
            </Show>
          </>
        )}
      </Match>
    </Switch>
  );
}

/** Le champ de résultats réutilise la place de la loupe, avec les filtres de la page. */
function ChampResultats(props: { demande: Demande; courrier: Courrier }) {
  const lieu = useLocation<{ retour?: string }>();
  const naviguer = useNavigate();
  let champ!: HTMLInputElement;
  let minuterie: number | undefined;
  createEffect(
    () => props.demande.requete,
    (requete) => {
      if (champ.value.trim() !== requete) champ.value = requete;
    },
  );
  onSettled(() => () => window.clearTimeout(minuterie));
  function effacer() {
    if (lieu.state?.retour) naviguer(-1);
    else naviguer(retourDe(props.demande.perimetre), { replace: true });
  }
  function affiner() {
    window.clearTimeout(minuterie);
    const requete = champ.value.trim();
    const nouvelle = { ...props.demande, requete, enLigne: false };
    if (!requete || cherchable(requete))
      naviguer(cheminDesResultats(nouvelle), {
        replace: true,
        state: lieu.state,
      });
  }
  return (
    <div class={vue.requete} data-requete>
      <input
        ref={champ}
        type="search"
        autocomplete="off"
        maxlength={256}
        aria-label={`${t("searchIn")} ${nomPerimetre(props.demande.perimetre, props.courrier)}`}
        placeholder={t("search")}
        onInput={() => {
          window.clearTimeout(minuterie);
          minuterie = window.setTimeout(affiner, DELAI);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") affiner();
        }}
      />
      <button
        type="button"
        aria-label={t("searchClear")}
        class={styles.effacerRecherche}
        onClick={effacer}
      >
        <Icone nom="fermer" libelle={t("searchClear")} />
      </button>
    </div>
  );
}

interface Portee {
  courrier: Courrier;
  perimetre: Perimetre;
  reunie?: boolean;
}

/** La barre reste montée pendant la navigation dans cette boîte. */
export function RechercheRapide(props: Portee) {
  const [ouverte, ouvrir] = createSignal(false);
  const lieu = useLocation();
  const courante = createMemo(() =>
    lieu.pathname === "/recherche"
      ? saisieDesResultats(lieu.search)
      : undefined,
  );
  // En mémoire uniquement, pour cette boîte et cet onglet. Jamais de saisie inachevée.
  const [recentes, lister] = createSignal<string[]>([]);
  let loupe!: HTMLButtonElement;
  let zone!: HTMLElement;
  function fermer(rendreFocus: boolean) {
    ouvrir(false);
    if (rendreFocus) queueMicrotask(() => loupe.focus({ preventScroll: true }));
  }
  const sans = (mot: string) => recentes().filter((r) => r !== mot);
  onSettled(() => clavier.lier("recherche", () => ouvrir(true)));
  return (
    <search
      ref={zone}
      class={styles.recherche}
      onKeyDown={(e) => {
        if (!ouverte() || e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        fermer(true);
      }}
    >
      <button
        ref={loupe}
        class={styles.icone}
        type="button"
        aria-label={t("search")}
        aria-expanded={ouverte() ? "true" : "false"}
        aria-keyshortcuts="S /"
        onClick={() => ouvrir(!ouverte())}
      >
        <Icone nom="recherche" libelle={t("search")} />
      </button>
      <Show when={!ouverte() && courante()}>
        {(demande) => (
          <ChampResultats demande={demande()} courrier={props.courrier} />
        )}
      </Show>
      <Show when={ouverte()}>
        <ChampRapide
          {...props}
          zone={zone}
          fermer={fermer}
          recentes={recentes()}
          oublier={(mot) => lister(sans(mot))}
          retenir={(mot) => lister([mot, ...sans(mot)].slice(0, COURTE))}
        />
      </Show>
    </search>
  );
}

function ChampRapide(
  props: Portee & {
    zone: HTMLElement;
    fermer: (rendreFocus: boolean) => void;
    recentes: string[];
    oublier: (mot: string) => void;
    retenir: (mot: string) => void;
  },
) {
  const naviguer = useNavigate();
  const lieu = useLocation();
  const recherche = creerRecherche(lecteurRecherche(props.courrier.compte));
  const [saisie, saisir] = createSignal("");
  let champ!: HTMLInputElement;
  let minuterie: number | undefined;
  onSettled(() => {
    champ.focus();
    function quitter(e: Event) {
      if (!e.composedPath().includes(props.zone)) props.fermer(false);
    }
    document.addEventListener("pointerdown", quitter, true);
    document.addEventListener("focusin", quitter, true);
    // Panneau ouvert, S ou / ramène le focus dans le champ.
    const retirer = clavier.lier("recherche", () => champ.focus());
    return () => {
      document.removeEventListener("pointerdown", quitter, true);
      document.removeEventListener("focusin", quitter, true);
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
      reunie: props.reunie,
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
  function tout(requete = saisie().trim()) {
    if (!cherchable(requete)) return;
    props.retenir(requete);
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
    <>
      <div class={styles.saisieRapide}>
        <input
          ref={champ}
          type="search"
          autocomplete="off"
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
        <button
          type="button"
          aria-label={t("searchClear")}
          class={styles.effacerRecherche}
          onClick={() => props.fermer(true)}
        >
          <Icone nom="fermer" libelle={t("searchClear")} />
        </button>
      </div>
      <Show when={!saisie().trim() && props.recentes.length}>
        <div class={styles.panneauRecherche}>
          <strong>{t("searchRecent")}</strong>
          <ul class={styles.recentes} aria-label={t("searchRecent")}>
            <For each={props.recentes}>
              {(mot) => (
                <li>
                  <button type="button" onClick={() => tout(mot)}>
                    <span aria-hidden="true">
                      <Icone nom="historique" libelle={t("searchRecent")} />
                    </span>
                    <span>{mot}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`${t("searchForget")} ${mot}`}
                    onClick={() => {
                      props.oublier(mot);
                      champ.focus();
                    }}
                  >
                    <Icone nom="fermer" libelle={t("searchForget")} />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
      <Show when={cherchable(saisie())}>
        <div class={styles.panneauRecherche}>
          <Resultats
            recherche={recherche}
            courrier={props.courrier}
            nom={nom()}
            ouvrir={(resultat) => {
              const trouve = pret(recherche.etat());
              if (trouve) props.retenir(trouve.demande.requete);
              aller(cheminDuResultat(resultat));
            }}
          />
          <button
            type="button"
            class={styles.tousResultats}
            onClick={() => tout()}
          >
            {t("searchAll")}
          </button>
        </div>
      </Show>
    </>
  );
}

/** Écran rendu quand on efface une recherche ouverte directement. */
function retourDe(perimetre: Perimetre) {
  if (perimetre === "tri") return "/nouveaux-expediteurs";
  return cheminVue(perimetre === "tout" ? "reception" : perimetre);
}

function Suite(props: { recherche: Recherche; occupe: boolean }) {
  return (
    <Show when={pret(props.recherche.etat())}>
      {(trouve) => (
        <Show when={trouve().page.curseur_suivant}>
          <div class={styles.suite}>
            <button
              type="button"
              class={styles.suivants}
              disabled={props.occupe}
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

function passagesParBoite(recherche: Recherche, compte: number) {
  // Garder la même file lors d’une sélection ou du chargement d’une page de plus.
  const demandeEnLigne = createMemo(() => {
    const courant = pret(recherche.etat());
    if (courant?.demande.enLigne && courant.page.compte === compte)
      return courant.demande;
  });
  return createMemo(() => {
    const active = demandeEnLigne();
    if (active) {
      return parBoite(compte, creerPassages(active, compte), (id) =>
        creerPassages(active, id),
      );
    }
  });
}

// Résultat ouvert depuis chaque page de résultats, et son rang. Au retour du fil, le
// focus le retrouve, prend sa place si le fil est parti, ou rejoint le titre.
const ouverts = new Map<string, { fil: string; rang: number }>();

/** Page de tous les résultats. Effacer la recherche rend la vue d’où elle part. */
export default function EcranRecherche(props: {
  courrier: Courrier;
  toutes?: boolean;
  actualiser: () => Promise<void>;
}) {
  const lieu = useLocation<{ retour?: string; origine?: Vue }>();
  const naviguer = useNavigate();
  const recherche = creerRecherche(lecteurRecherche(props.courrier.compte));
  const demande = createMemo(() => {
    const d = demandeDesResultats(lieu.search);
    if (d) return { ...d, reunie: props.toutes && reunissable(d.perimetre) };
  });
  const passages = passagesParBoite(recherche, props.courrier.compte);
  createEffect(demande, (courante) => {
    if (courante) void recherche.chercher(courante);
    else recherche.effacer();
  });
  onSettled(() => {
    void props.courrier.dossiers.charger();
  });
  function changer(nouvelle: Demande) {
    naviguer(cheminDesResultats(nouvelle), {
      replace: true,
      state: lieu.state,
    });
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
      if (!etat || !courante || courante.enLigne || etat.demande !== courante)
        return undefined;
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
  const lot = createMemo(() => {
    const courante = demande();
    if (!courante) return;
    return creerLotRecherche(
      recherche,
      {
        compte: props.courrier.compte,
        appliquerRecherche(intention) {
          if (!courante.reunie)
            return props.courrier.appliquerRecherche(intention);
          const reunion = pret(recherche.etat())?.page.reunion;
          if (!reunion) return Promise.resolve(intention.cibles);
          return appliquerEnsemble(
            props.courrier,
            reunion.boites,
            intention,
            props.actualiser,
          );
        },
      },
      courante,
    );
  });
  createEffect(lot, (actuel) => {
    if (!actuel) return;
    const retirer = lierLignes(() => zone, "[data-resultat]", clavier, {
      ...actuel.selection,
      cocher: () => void actuel.tout(),
    });
    return () => {
      retirer();
      actuel.quitter();
    };
  });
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
    <main ref={zone} class={`${styles.defilement} ${vue.fond}`}>
      <div class={vue.page}>
        <Show
          when={demande() ?? saisieDesResultats(lieu.search)}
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
                <h1 class={styles.sr} tabindex="-1">
                  {t("searchResults")}
                </h1>
                <PanneauAvance
                  demande={courante()}
                  courrier={props.courrier}
                  nommer={(perimetre) =>
                    nomPerimetre(perimetre, props.courrier)
                  }
                  appliquer={changer}
                />
                <div class={vue.messages}>
                  <CriteresActifs demande={courante()} changer={changer} />
                  <Show
                    when={lot()}
                    fallback={<p class={styles.vide}>{t("searchPrompt")}</p>}
                  >
                    {(actuel) => (
                      <Resultats
                        recherche={recherche}
                        courrier={props.courrier}
                        passages={passages()}
                        nom={nom()}
                        complete={{
                          lot: actuel(),
                          poursuivre: () => poursuivre(courante()),
                          filtrer: changer,
                          aucun: () => (
                            <AucunResultat
                              demande={courante()}
                              portee={portee()}
                              changer={changer}
                            />
                          ),
                          dossier: (resultat) =>
                            nommerDossier(props.courrier, courante(), resultat),
                        }}
                        ouvrir={(resultat) =>
                          ouvrir(resultat, courante().perimetre)
                        }
                      />
                    )}
                  </Show>
                </div>
              </>
            );
          }}
        </Show>
      </div>
    </main>
  );
}
