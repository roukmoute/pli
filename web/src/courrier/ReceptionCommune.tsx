import { useNavigate } from "@solidjs/router";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { actionsUnifiees, grouper, requeteDe } from "../sync/actions-unifiees";
import { basculerAppareil } from "../sync/cache";
import { dossiersRecus, visibles } from "../sync/pages-api";
import type {
  BoiteReception,
  creerReceptionCommune,
} from "../sync/reception-unifiee";
import { lireSession } from "../sync/session";
import type { Dossier } from "../sync/vues";
import { ChoixDossier } from "./Archives";
import styles from "./courrier.module.css";
import { Ligne } from "./Ligne";

interface Choix {
  boite: BoiteReception;
  dossiers: Dossier[];
  conclure: (retenu: boolean) => void;
}
export default function ReceptionCommune(props: {
  compte: number;
  reception: ReturnType<typeof creerReceptionCommune>;
  conserver: () => Promise<string | undefined>;
}) {
  const nav = useNavigate();
  const reception = props.reception;
  const boites = () => reception.pages()[0]?.boites ?? [];
  const actions = actionsUnifiees(reception.actualiser, boites);
  const fils = createMemo(() => actions.lignes(reception.pages()));
  const selection = actions.selection;
  const [erreur, signaler] = createSignal("");
  const [demande, demander] = createSignal<Choix>();
  const [archivage, archiverEnCours] = createSignal(false);
  const [echecChoix, refuserChoix] = createSignal(false);
  let presente = true;
  onSettled(() => {
    return () => {
      presente = false;
      demande()?.conclure(false);
    };
  });

  async function ouvrir(compte: number, chemin: string) {
    signaler("");
    try {
      if (compte === props.compte) {
        nav(chemin, { state: { retour: "/reception", origine: "reception" } });
        return;
      }
      const session = await lireSession(compte);
      const obstacle = await props.conserver();
      if (obstacle) {
        signaler(obstacle);
        return;
      }
      await basculerAppareil(session);
      window.location.assign(`${chemin}?boite=${compte}`);
    } catch {
      signaler("Cette boîte est indisponible. Réessayez.");
    }
  }

  async function destination(boite: BoiteReception) {
    const r = await requeteDe(boite.id)("/folders");
    const dossiers = visibles(dossiersRecus(await r.json()));
    if (dossiers.some((d) => d.role === "archive")) return true;
    if (!presente) return false;
    refuserChoix(false);
    return new Promise<boolean>((conclure) =>
      demander({ boite, dossiers, conclure }),
    );
  }
  function terminer(retenu: boolean) {
    demande()?.conclure(retenu);
    demander(undefined);
  }
  async function choisir(c: Choix, dossier: number) {
    try {
      await requeteDe(c.boite.id)("/folders/archive", "PUT", { dossier });
      terminer(true);
    } catch {
      refuserChoix(true);
    }
  }
  async function archiver() {
    if (archivage()) return;
    archiverEnCours(true);
    signaler("");
    try {
      const lots = grouper([...selection.choisis()]);
      const prets: string[] = [];
      for (const boite of boites()) {
        const lot = lots.get(boite.id);
        if (!lot) continue;
        try {
          if (await destination(boite))
            prets.push(...lot.map((id) => `${boite.id}:${id}`));
        } catch {
          signaler(
            `Les archives de ${boite.adresse} sont indisponibles. Réessayez.`,
          );
        }
      }
      if (presente && prets.length) await selection.partir("archiver", prets);
    } finally {
      archiverEnCours(false);
    }
  }

  return (
    <main class={styles.defilement}>
      <div class={styles.colonne}>
        <header class={styles.enteteListe}>
          <h1>{t("inbox")}</h1>
          <details class={styles.choixExpediteur}>
            <summary class={styles.ecrire}>
              <Icone nom="ecrire" libelle={t("compose")} />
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
        <ul class={styles.origines} aria-label="Boîtes réunies dans Réception">
          <For each={boites()}>
            {(boite) => (
              <li>
                <button
                  class={styles.lienOrigine}
                  type="button"
                  onClick={() => void ouvrir(boite.id, "/reception/boite")}
                >
                  {boite.adresse}{" "}
                  <span>
                    {boite.total} {boite.total > 1 ? "fils" : "fil"}
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
        <For each={boites().filter((b) => b.en_attente > 0)}>
          {(b) => (
            <button
              type="button"
              class={styles.tri}
              onClick={() => void ouvrir(b.id, "/nouveaux-expediteurs")}
            >
              {t("screener")} · {b.adresse} <strong>{b.en_attente}</strong>
            </button>
          )}
        </For>
        <Show when={erreur()}>{(texte) => <p role="alert">{texte()}</p>}</Show>
        <Show when={reception.echec()}>
          <p role="alert">
            La Réception commune est indisponible.{" "}
            <button type="button" onClick={() => void reception.actualiser()}>
              Réessayer
            </button>
          </p>
        </Show>
        <Show
          when={reception.pages().length}
          fallback={
            <Show when={!reception.echec()}>
              <p role="status">Chargement de la Réception…</p>
            </Show>
          }
        >
          <Show when={fils().length || selection.choisis().size}>
            <div class={styles.selection}>
              <label class={styles.touteLaPage}>
                <input
                  type="checkbox"
                  aria-label="Sélectionner les fils affichés"
                  checked={
                    fils().length > 0 &&
                    fils().every((f) => selection.choisis().has(f.id))
                  }
                  onChange={(e) =>
                    selection.cocher(
                      fils().map((f) => f.id),
                      e.currentTarget.checked,
                    )
                  }
                />
                {t("select")}
              </label>
              <Show when={selection.choisis().size}>
                <button
                  type="button"
                  class={styles.boutonLot}
                  disabled={archivage()}
                  onClick={() => void archiver()}
                >
                  {t("archiveSelection")}
                </button>
                <button
                  type="button"
                  class={styles.boutonLot}
                  onClick={() =>
                    void selection.partir("corbeille", [...selection.choisis()])
                  }
                >
                  Supprimer la sélection
                </button>
                <For each={[true, false]}>
                  {(lu) => (
                    <button
                      class={styles.boutonLot}
                      type="button"
                      onClick={() =>
                        void selection.marquer(
                          [...selection.choisis()],
                          "lu",
                          lu,
                        )
                      }
                    >
                      {t(lu ? "markRead" : "markUnread")}
                    </button>
                  )}
                </For>
              </Show>
            </div>
          </Show>
          <Show when={selection.echecs()}>
            {(n) => (
              <p role="alert">Modification non confirmée pour {n()} fil(s).</p>
            )}
          </Show>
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
                    {t(section === "nouveaux" ? "newThreads" : "seenThreads")}
                  </h2>
                  <Show
                    when={groupe().length}
                    fallback={
                      <p class={styles.vide}>
                        {t(section === "nouveaux" ? "emptyNew" : "emptySeen")}
                      </p>
                    }
                  >
                    <ul class={styles.fils}>
                      <For each={groupe()} keyed={(f) => f.id}>
                        {(f) => (
                          <Ligne
                            fil={f()}
                            boite={
                              boites().find((b) => b.id === f().compte)?.adresse
                            }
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
          <Show when={reception.pages().at(-1)?.curseur_suivant}>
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
        <Show when={demande()}>
          {(c) => (
            <ChoixDossier
              titre={`${t("archiveDestination")} · ${c().boite.adresse}`}
              aide={t("archiveDestinationHelp")}
              vide={t("archiveNoFolder")}
              dossiers={c().dossiers.filter(
                (d) => d.role === null && d.selectable,
              )}
              catalogue={{
                statut: "pret",
                valeur: c().dossiers,
                perime: false,
              }}
              alerte={echecChoix() && t("archiveDestinationError")}
              choisir={(d) => void choisir(c(), d)}
              renoncer={() => terminer(false)}
            />
          )}
        </Show>
      </div>
    </main>
  );
}
