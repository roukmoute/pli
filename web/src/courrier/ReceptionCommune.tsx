import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import {
  IndiceTouche,
  OutilsSelection,
  raccourciDe,
} from "../clavier/barre-selection";
import { replierParEchap } from "../clavier/echap";
import { lierLignes } from "../clavier/lignes";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import {
  type ActionsUnifiees,
  cheminDuFil,
  grouper,
  requeteDe,
} from "../sync/actions-unifiees";
import { basculerAppareil } from "../sync/cache";
import {
  choisirReception,
  ouvrirDansBoite,
  reprendreCommune,
  retenirCommune,
} from "../sync/onglet";
import { dossiersRecus, visibles } from "../sync/pages-api";
import { PILES, type Pile } from "../sync/piles";
import type {
  BoiteReception,
  creerReceptionCommune,
  VueReunie,
} from "../sync/reception-unifiee";
import type { Selection } from "../sync/selection";
import { lireSession } from "../sync/session";
import type { Dossier } from "../sync/vues";
import { ChoixDossier } from "./Archives";
import styles from "./courrier.module.css";
import { APPROCHE } from "./defilement";
import {
  EtiquetteBoite,
  ReglageEtiquettes,
  reperesDesBoites,
} from "./Etiquettes";
import { Ligne } from "./Ligne";

interface Choix {
  boite: BoiteReception;
  dossiers: Dossier[];
  conclure: (retenu: boolean) => void;
}
export function CommandesSelection(props: {
  fils: { id: string }[];
  selection: Selection;
  enCours: boolean;
  archiver: () => void;
}) {
  return (
    <>
      <Show when={props.fils.length || props.selection.choisis().size}>
        <div
          class={styles.selection}
          data-actif={props.selection.choisis().size ? "oui" : undefined}
        >
          <label class={styles.touteLaPage}>
            <input
              type="checkbox"
              aria-label={t("selectShownThreads")}
              checked={
                props.fils.length > 0 &&
                props.fils.every((f) => props.selection.choisis().has(f.id))
              }
              onChange={(e) =>
                props.selection.cocher(
                  props.fils.map((f) => f.id),
                  e.currentTarget.checked,
                )
              }
            />
            {t("select")}
          </label>
          <span role="status" aria-live="polite" aria-atomic="true">
            <Show when={props.selection.choisis().size}>
              {(nombre) => (
                <>
                  {nombre()}{" "}
                  {t(nombre() === 1 ? "selectedThread" : "selectedThreads")}{" "}
                  {t("selectionOf")} {props.fils.length}
                </>
              )}
            </Show>
          </span>
          <Show when={props.selection.choisis().size}>
            <OutilsSelection class={styles.outilsSelection}>
              <For each={PILES}>
                {(pile) => {
                  const nom =
                    pile === PILES[0] ? "plusTardSelection" : "deCoteSelection";
                  return (
                    <button
                      type="button"
                      class={styles.boutonLot}
                      onClick={() => {
                        void props.selection.empiler(
                          [...props.selection.choisis()],
                          pile.marque as Pile,
                        );
                        annonces.annoncer(
                          `${t("stackAdded")} ${t(pile.titre)}`,
                        );
                      }}
                      {...raccourciDe(nom)}
                    >
                      {t(pile.action)}
                      <IndiceTouche nom={nom} />
                    </button>
                  );
                }}
              </For>
              <For each={[true, false]}>
                {(lu) => {
                  const nom = lu ? "luSelection" : "nonLuSelection";
                  return (
                    <button
                      class={styles.boutonLot}
                      type="button"
                      onClick={() =>
                        void props.selection.marquer(
                          [...props.selection.choisis()],
                          "lu",
                          lu,
                        )
                      }
                      {...raccourciDe(nom)}
                    >
                      {t(lu ? "markRead" : "markUnread")}
                      <IndiceTouche nom={nom} />
                    </button>
                  );
                }}
              </For>
              <button
                type="button"
                class={styles.boutonLot}
                disabled={props.enCours}
                onClick={props.archiver}
                {...raccourciDe("archiverSelection")}
              >
                {t("archiveSelection")}
                <IndiceTouche nom="archiverSelection" />
              </button>
              <button
                type="button"
                class={styles.boutonLot}
                onClick={() =>
                  void props.selection.partir("corbeille", [
                    ...props.selection.choisis(),
                  ])
                }
                {...raccourciDe("supprimerSelection")}
              >
                {t("trashSelection")}
                <IndiceTouche nom="supprimerSelection" />
              </button>
              <button
                class={styles.fermerSelection}
                type="button"
                aria-label={t("closeSelection")}
                aria-keyshortcuts="Escape"
                onClick={() => props.selection.aucun()}
              >
                <span aria-hidden="true">✕</span>
                <IndiceTouche nom="deselectionner" />
              </button>
            </OutilsSelection>
          </Show>
        </div>
      </Show>
      <Show when={props.selection.echecs()}>
        {(n) => (
          <p role="alert">
            {t("flagsUnconfirmed")} {n()} {t(n() === 1 ? "thread" : "threads")}.
          </p>
        )}
      </Show>
    </>
  );
}

/**
 * Retour d’une autre boîte, par une nouvelle page : la sélection et la position laissées
 * avant de l’ouvrir reviennent, réduites aux fils que la Réception réunie montre encore.
 */
function reprendreAuRetour(
  vue: VueReunie,
  fils: () => readonly { id: string }[],
  selection: Selection,
  zone: () => HTMLElement,
) {
  let reprise = reprendreCommune(vue);
  createEffect(fils, (presents) => {
    if (!reprise || !presents.length) return;
    const ids = new Set(presents.map((f) => f.id));
    selection.cocher(
      reprise.choisis.filter((id) => ids.has(id)),
      true,
    );
    zone().scrollTop = reprise.haut;
    reprise = undefined;
  });
  // Rendue par le cache du navigateur, la page a gardé sa sélection : la reprise laissée
  // en partant ne doit pas resservir au prochain affichage.
  onSettled(() => {
    const oublier = (e: PageTransitionEvent) => {
      if (e.persisted) reprendreCommune(vue);
    };
    window.addEventListener("pageshow", oublier);
    return () => window.removeEventListener("pageshow", oublier);
  });
}

/**
 * Archivage de la sélection réunie. Une boîte sans dossier d’archives fait d’abord choisir
 * le sien ; la page partie, plus rien ne s’archive.
 */
function creerArchivage(entree: {
  boites: () => BoiteReception[];
  selection: Selection;
  signaler: (texte: string) => void;
  presente: () => boolean;
}) {
  const [demande, demander] = createSignal<Choix>();
  const [enCours, archiverEnCours] = createSignal(false);
  const [echec, refuserChoix] = createSignal(false);
  async function destination(boite: BoiteReception) {
    const r = await requeteDe(boite.id)("/folders");
    const dossiers = visibles(dossiersRecus(await r.json()));
    if (dossiers.some((d) => d.role === "archive")) return true;
    if (!entree.presente()) return false;
    return new Promise<boolean>((conclure) =>
      demander({ boite, dossiers, conclure }),
    );
  }
  function terminer(choix: Choix, retenu: boolean) {
    if (demande() !== choix) return;
    choix.conclure(retenu);
    refuserChoix(false);
    demander(undefined);
  }
  async function choisir(c: Choix, dossier: number) {
    try {
      await requeteDe(c.boite.id)("/folders/archive", "PUT", { dossier });
      terminer(c, true);
    } catch {
      if (demande() === c) refuserChoix(true);
    }
  }
  async function archiver() {
    if (enCours()) return;
    archiverEnCours(true);
    entree.signaler("");
    try {
      const lots = grouper([...entree.selection.choisis()]);
      const prets: string[] = [];
      for (const boite of entree.boites()) {
        const lot = lots.get(boite.id);
        if (!lot) continue;
        try {
          if (await destination(boite))
            prets.push(...lot.map((id) => `${boite.id}:${id}`));
        } catch {
          entree.signaler(
            `${t("archivesOf")} ${boite.adresse} ${t("archivesUnavailable")}`,
          );
        }
      }
      if (entree.presente()) await entree.selection.partir("archiver", prets);
    } finally {
      archiverEnCours(false);
    }
  }
  return {
    demande,
    enCours,
    echec,
    terminer,
    choisir,
    archiver,
    /** La page partie, un choix en attente se conclut sans archiver. */
    abandonner() {
      demande()?.conclure(false);
    },
  };
}
type Archivage = ReturnType<typeof creerArchivage>;

/** Choix du dossier d’archives d’une boîte qui n’en a pas encore. */
function ChoixArchives(props: { archivage: Archivage }) {
  return (
    <Show when={props.archivage.demande()}>
      {(c) => (
        <ChoixDossier
          titre={`${t("archiveDestination")} · ${c().boite.adresse}`}
          aide={t("archiveDestinationHelp")}
          vide={t("archiveNoFolder")}
          dossiers={c().dossiers.filter((d) => d.role === null && d.selectable)}
          catalogue={{
            statut: "pret",
            valeur: c().dossiers,
            perime: false,
          }}
          alerte={props.archivage.echec() && t("archiveDestinationError")}
          choisir={(d) => void props.archivage.choisir(c(), d)}
          renoncer={() => props.archivage.terminer(c(), false)}
        />
      )}
    </Show>
  );
}

/** Chemin de chaque liste réunie, d’où ses fils s’ouvrent et où ils reviennent. */
const CHEMINS: Record<VueReunie, string> = {
  reception: "/reception",
  flux: "/flux",
  justificatifs: "/justificatifs",
  repondre_plus_tard: PILES[0].chemin,
  de_cote: PILES[1].chemin,
};

/** Ce qu’une liste réunie passe à son corps quand elle n’en montre pas les sections. */
export interface CorpsCommun {
  fils: ReturnType<ActionsUnifiees["lignes"]>;
  reperes: ReturnType<typeof reperesDesBoites>;
  selection: Selection;
  /** Ouvre un chemin dans la boîte du fil, en changeant de boîte au besoin. */
  ouvrir: (compte: number, chemin: string) => void;
}

/**
 * Corps d’une liste réunie qui se lit d’un trait, comme les Justificatifs : du plus
 * récent au plus ancien, lus ou non, chaque ligne rejoint sa lettre dans sa boîte.
 */
export function LignesReunies(props: { commun: CorpsCommun }) {
  return (
    <ul class={styles.fils}>
      <For each={props.commun.fils} keyed={(f) => f.id}>
        {(f) => (
          <Ligne
            fil={f()}
            boite={props.commun.reperes.get(f().compte)}
            selection={props.commun.selection}
            focus={() => {}}
            glisser={() => {}}
            ouvrir={() => props.commun.ouvrir(f().compte, cheminDuFil(f()))}
          />
        )}
      </For>
    </ul>
  );
}

/**
 * Liste réunie pour toutes les boîtes de la session : la Réception, ou une autre liste du
 * menu, chaque fil avec l’étiquette de sa boîte. Un fil d’une autre boîte s’ouvre dans
 * celle-ci.
 */
export default function ReceptionCommune(props: {
  compte: number;
  reception: ReturnType<typeof creerReceptionCommune>;
  /** Liste réunie : la Réception, ou une autre liste du menu. */
  vue: VueReunie;
  titre: string;
  /** Corps d’une liste qui ne se lit pas en sections, comme les cartes du Flux. */
  corps?: (commun: CorpsCommun) => JSX.Element;
  /**
   * Sélection et actions en attente de la Réception réunie : elles vivent avec elle, et
   * un fil ouvert par erreur les retrouve au retour.
   */
  actions: ActionsUnifiees;
  /** En tête de la Réception : les lettres de Pli, accueil du recyclage et fils remontés. */
  entete?: JSX.Element;
  conserver: () => Promise<string | undefined>;
}) {
  const nav = useNavigate();
  const reception = props.reception;
  const vue = props.vue;
  const enReception = vue === "reception";
  const chemin = CHEMINS[vue];
  // Choisir une boîte depuis la liste réunie montre cette liste dans cette seule boîte.
  const cheminBoite = enReception ? "/reception/boite" : chemin;
  const boites = () => reception.fenetre()?.boites ?? [];
  const reperes = createMemo(() => reperesDesBoites(boites()));
  const actions = props.actions;
  const fils = createMemo(() =>
    actions.lignes(reception.fenetre()?.fils ?? []),
  );
  const enAttente = createMemo(() =>
    enReception ? boites().filter((b) => b.en_attente > 0) : [],
  );
  const selection = actions.selection;
  const [erreur, signaler] = createSignal("");
  let presente = true;
  const archivage = creerArchivage({
    boites,
    selection,
    signaler,
    presente: () => presente,
  });
  let zone!: HTMLElement;
  // Comme dans une boîte seule : J, K, X, Maj pour étendre, Ctrl+A et Échap.
  onSettled(() => lierLignes(() => zone, "[data-fil]", clavier, selection));
  reprendreAuRetour(vue, fils, selection, () => zone);
  onSettled(() => {
    zone.scrollTop = reception.position.haut;
    return () => {
      presente = false;
      archivage.abandonner();
    };
  });

  async function ouvrir(compte: number, cible: string) {
    signaler("");
    // Choisir une boîte la garde d’une liste à l’autre, jusqu’au retour à toutes. La
    // portée change au départ seulement : la Réception réunie reste là pendant la bascule.
    const garder = () => {
      if (cible === cheminBoite) choisirReception("filtre");
    };
    try {
      if (compte === props.compte) {
        garder();
        nav(cible, { state: { retour: chemin, origine: vue } });
        return;
      }
      const session = await lireSession(compte);
      const obstacle = await props.conserver();
      if (obstacle) {
        signaler(obstacle);
        return;
      }
      await basculerAppareil(session);
      if (!presente) return;
      retenirCommune({
        vue,
        choisis: [...selection.choisis()],
        haut: zone.scrollTop,
      });
      garder();
      ouvrirDansBoite(compte, cible);
    } catch {
      signaler(t("mailboxUnavailable"));
    }
  }

  return (
    <main
      ref={zone}
      class={styles.defilement}
      onScroll={() => {
        reception.position.haut = zone.scrollTop;
        if (zone.scrollHeight - zone.scrollTop - zone.clientHeight < APPROCHE)
          void reception.suivante();
      }}
    >
      <div class={`${styles.colonne} ${styles.listeCourrier}`}>
        <header class={styles.enteteListe}>
          <h1>{props.titre}</h1>
          <details
            name="reception"
            class={styles.boites}
            onKeyDown={replierParEchap}
          >
            <summary>
              {boites().length}{" "}
              {t(boites().length > 1 ? "unifiedCountMany" : "unifiedCount")}
            </summary>
            <div class={styles.barreOrigines}>
              <ul
                class={styles.origines}
                aria-label={
                  enReception
                    ? t("unifiedMailboxes")
                    : `${t("unifiedMailboxesIn")} ${props.titre}`
                }
              >
                <For each={boites()}>
                  {(boite) => (
                    <li>
                      <button
                        class={styles.lienOrigine}
                        type="button"
                        onClick={() => void ouvrir(boite.id, cheminBoite)}
                      >
                        <span aria-hidden="true">
                          <EtiquetteBoite
                            boite={{
                              ...boite.etiquette,
                              adresse: boite.adresse,
                            }}
                          />
                        </span>
                        {boite.adresse}{" "}
                        <span class={styles.compteurOrigine}>
                          {boite.total}{" "}
                          {t(boite.total > 1 ? "threads" : "thread")}
                        </span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={boites().length}>
                <ReglageEtiquettes
                  boites={boites()}
                  actualiser={reception.actualiser}
                />
              </Show>
            </div>
          </details>
          <Show
            when={enAttente().length > 1}
            fallback={
              <For each={enAttente()}>
                {(b) => (
                  <button
                    type="button"
                    class={styles.tri}
                    title={b.adresse}
                    aria-label={`${t("screener")} · ${b.adresse} ${b.en_attente}`}
                    onClick={() => void ouvrir(b.id, "/nouveaux-expediteurs")}
                  >
                    {t("screener")} <strong>{b.en_attente}</strong>
                  </button>
                )}
              </For>
            }
          >
            <details
              name="reception"
              class={styles.triReuni}
              onKeyDown={replierParEchap}
            >
              <summary class={styles.tri}>
                {t("screener")}
                <strong>
                  {enAttente().reduce((total, b) => total + b.en_attente, 0)}
                </strong>
              </summary>
              <div class={styles.comptesTri}>
                <For each={enAttente()}>
                  {(b) => (
                    <button
                      type="button"
                      onClick={() => void ouvrir(b.id, "/nouveaux-expediteurs")}
                    >
                      <EtiquetteBoite
                        boite={{ ...b.etiquette, adresse: b.adresse }}
                      />
                      <bdi>{b.adresse}</bdi>
                      <strong>{b.en_attente}</strong>
                    </button>
                  )}
                </For>
              </div>
            </details>
          </Show>
          <details
            name="reception"
            class={styles.choixExpediteur}
            onKeyDown={replierParEchap}
          >
            <summary class={styles.ecrire}>
              <span aria-hidden="true">
                <Icone nom="ecrire" libelle={t("compose")} />
              </span>
              {t("compose")}
            </summary>
            <div class={styles.actionsCompte}>
              <For each={boites()}>
                {(b) => (
                  <button
                    type="button"
                    onClick={() => void ouvrir(b.id, "/ecrire")}
                  >
                    {b.adresse}
                  </button>
                )}
              </For>
            </div>
          </details>
        </header>
        <Show when={erreur()}>{(texte) => <p role="alert">{texte()}</p>}</Show>
        <Show when={reception.echec()}>
          <p role="alert">
            {t(enReception ? "unifiedUnavailable" : "unifiedListUnavailable")}{" "}
            <button type="button" onClick={() => void reception.actualiser()}>
              {t("retry")}
            </button>
          </p>
        </Show>
        <Show
          when={reception.fenetre()}
          fallback={
            <Show when={!reception.echec()}>
              <p role="status">
                {t(enReception ? "inboxLoading" : "listLoading")}
              </p>
            </Show>
          }
        >
          {props.entete}
          <CommandesSelection
            fils={fils()}
            selection={selection}
            enCours={archivage.enCours()}
            archiver={() => void archivage.archiver()}
          />
          <Show
            when={props.corps}
            keyed
            fallback={
              <For each={["nouveaux", "deja_vus"] as const}>
                {(section) => {
                  const groupe = () =>
                    fils().filter((f) => f.non_lu === (section === "nouveaux"));
                  return (
                    <section
                      class={styles.section}
                      data-section={section}
                      aria-labelledby={`commun-${section}`}
                    >
                      <h2 id={`commun-${section}`}>
                        {t(
                          section === "nouveaux" ? "newThreads" : "seenThreads",
                        )}
                      </h2>
                      <Show
                        when={groupe().length}
                        fallback={
                          <p class={styles.vide}>
                            {t(
                              section === "nouveaux" ? "emptyNew" : "emptySeen",
                            )}
                          </p>
                        }
                      >
                        <ul class={styles.fils}>
                          <For each={groupe()} keyed={(f) => f.id}>
                            {(f) => (
                              <Ligne
                                fil={f()}
                                boite={reperes().get(f().compte)}
                                selection={selection}
                                focus={() => {}}
                                glisser={() => {}}
                                ouvrir={() =>
                                  void ouvrir(
                                    f().compte,
                                    `/fil/${encodeURIComponent(f().original)}`,
                                  )
                                }
                              />
                            )}
                          </For>
                        </ul>
                      </Show>
                    </section>
                  );
                }}
              </For>
            }
          >
            {(corps) =>
              corps({
                // Le corps suit la liste : ses fils et ses boîtes se lisent à chaque usage.
                get fils() {
                  return fils();
                },
                get reperes() {
                  return reperes();
                },
                selection,
                ouvrir: (compte, cible) => void ouvrir(compte, cible),
              })
            }
          </Show>
          <Show when={reception.reste()}>
            <div class={styles.suite}>
              <button
                type="button"
                class={styles.suivants}
                disabled={reception.occupe()}
                onClick={() => void reception.suivante()}
              >
                {t("moreThreads")}
              </button>
            </div>
          </Show>
        </Show>
        <ChoixArchives archivage={archivage} />
      </div>
    </main>
  );
}
