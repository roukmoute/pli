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
import { IndiceTouche, raccourciDe } from "../clavier/barre-selection";
import { replierParEchap } from "../clavier/echap";
import { lierLignes } from "../clavier/lignes";
import { clavier } from "../clavier/raccourcis";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { type ActionsUnifiees, cheminDuFil } from "../sync/actions-unifiees";
import { basculerAppareil } from "../sync/cache";
import {
  choisirReception,
  ouvrirDansBoite,
  reprendreCommune,
  retenirCommune,
} from "../sync/onglet";
import { PILES } from "../sync/piles";
import type {
  creerReceptionCommune,
  VueReunie,
} from "../sync/reception-unifiee";
import type { Selection } from "../sync/selection";
import type { LettreAccueil } from "../sync/session";
import { lireSession } from "../sync/session";
import styles from "./courrier.module.css";
import { APPROCHE } from "./defilement";
import {
  EtiquetteBoite,
  ReglageEtiquettes,
  reperesDesBoites,
} from "./Etiquettes";
import { InvitationTri } from "./InvitationTri";
import { GroupeFils } from "./LettreRecyclage";
import { Ligne } from "./Ligne";
import { PaletteSelection } from "./PaletteSelection";
import { PileBas } from "./PileBas";

export function CommandesSelection(props: {
  fils: { id: string; non_lu: boolean }[];
  selection: Selection;
}) {
  return (
    <>
      <Show when={props.fils.length || props.selection.choisis().size}>
        <div
          class={`${styles.selection} ${styles.selectionReunie}`}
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
            <PaletteSelection
              reunie
              selection={props.selection}
              fils={props.fils}
              lot={() => [...props.selection.choisis()]}
              empilable
            >
              <button
                type="button"
                class={styles.boutonLot}
                aria-label={t("trashSelection")}
                onClick={() =>
                  void props.selection.partir("corbeille", [
                    ...props.selection.choisis(),
                  ])
                }
                {...raccourciDe("supprimerSelection")}
              >
                <Icone nom="corbeille" libelle={t("trashSelection")} />
                {t("delete")}
                <IndiceTouche nom="supprimerSelection" />
              </button>
            </PaletteSelection>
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
  presentation?: LettreAccueil[];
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
  let zone!: HTMLElement;
  // Comme dans une boîte seule : J, K, X, Maj pour étendre, Ctrl+A et Échap.
  onSettled(() => lierLignes(() => zone, "[data-fil]", clavier, selection));
  reprendreAuRetour(vue, fils, selection, () => zone);
  onSettled(() => {
    zone.scrollTop = reception.position.haut;
    return () => {
      presente = false;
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
        <header class={styles.enteteListe} data-vue={props.vue}>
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
                    <InvitationTri nombre={b.en_attente} />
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
                <InvitationTri
                  nombre={enAttente().reduce(
                    (total, b) => total + b.en_attente,
                    0,
                  )}
                />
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
            <summary
              class={styles.ecrire}
              aria-label={t("compose")}
              title={t("compose")}
            >
              <span aria-hidden="true">
                <Icone nom="ajouter" libelle={t("compose")} />
              </span>
              <span>{t("compose")}</span>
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
          <CommandesSelection fils={fils()} selection={selection} />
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
                      <GroupeFils
                        section={section}
                        fils={groupe()}
                        presentation={props.presentation}
                      >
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
                      </GroupeFils>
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
        <Show when={enReception}>
          <PileBas apercu={reception.fenetre()?.reponses} ouvrir={ouvrir} />
        </Show>
      </div>
    </main>
  );
}
