import {
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  useContext,
} from "solid-js";
import { Avatar } from "../components/Avatar";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import { ApiError } from "../sync/api";
import {
  type AccesRecyclage,
  type EtatRecyclage,
  PERIODES,
  type Periode,
  recyclage,
} from "../sync/recyclage";
import { ConfirmerGeste } from "./Confirmation";
import layout from "./courrier.module.css";
import { Symbole } from "./MenuMessage";
import styles from "./recyclage.module.css";
import { normaliser } from "./texte";

const NOMS_PERIODES: Record<Periode, CleLibelle> = {
  30: "recycling30",
  90: "recycling90",
  730: "recycling730",
};

function Recycle() {
  return (
    <svg
      viewBox="0 0 96 96"
      fill="none"
      stroke="currentColor"
      stroke-width="9"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M29 30 39 13Q47 1 54 13L67 35M51 31l16 4 4-16" />
      <path d="m76 50 10 17Q92 80 78 80H52m11-12L52 80l11 12" />
      <path d="M34 80H15Q1 80 9 66l13-22M6 48l16-4 4 16" />
    </svg>
  );
}

function Periodes() {
  return (
    <For each={PERIODES}>
      {(jours) => <option value={jours}>{t(NOMS_PERIODES[jours])}</option>}
    </For>
  );
}

/** Le sélecteur natif garde le clavier et la feuille de choix du téléphone. */
function ChoixPeriode(props: {
  libelle: string;
  valeur: Periode | null;
  choisir: (jours: Periode | null) => void;
}) {
  return (
    <label
      class={styles.periode}
      data-active={props.valeur ? "oui" : undefined}
    >
      <Recycle />
      <span aria-hidden="true">
        {props.valeur
          ? `${t("recyclingDelay")} ${t(NOMS_PERIODES[props.valeur])}`
          : t("recyclingNever")}
      </span>
      <select
        aria-label={props.libelle}
        value={props.valeur ?? ""}
        onChange={(e) => {
          const valeur = e.currentTarget.value;
          props.choisir(valeur ? (Number(valeur) as Periode) : null);
        }}
      >
        <option value="">{t("recyclingNever")}</option>
        <Periodes />
      </select>
    </label>
  );
}

const QUESTIONS: readonly (readonly [CleLibelle, CleLibelle])[] = [
  ["recyclingFaqTrash", "recyclingFaqTrashAnswer"],
  ["recyclingFaqClock", "recyclingFaqClockAnswer"],
  ["recyclingFaqDomains", "recyclingFaqDomainsAnswer"],
  ["recyclingFaqConflicts", "recyclingFaqConflictsAnswer"],
  ["recyclingFaqExclude", "recyclingFaqExcludeAnswer"],
  ["recyclingFaqFiles", "recyclingFaqFilesAnswer"],
];

function Correspondant(props: { adresse: string; nom?: string }) {
  const titre = () => props.nom || props.adresse;
  return (
    <div class={styles.identite}>
      <span class={styles.initiales} aria-hidden="true">
        <Avatar nom={titre()} />
      </span>
      <div>
        <strong>
          <bdi>{titre()}</bdi>
        </strong>
        <Show when={props.nom}>
          <bdi>{props.adresse}</bdi>
        </Show>
      </div>
    </div>
  );
}

function Ajout(props: {
  etat: EtatRecyclage;
  ajouter: (cible: string, jours: Periode) => Promise<boolean>;
}) {
  const [cible, saisir] = createSignal("");
  const terme = () => normaliser(cible());
  const suggestions = createMemo(() =>
    props.etat.suggestions.filter((adresse) =>
      normaliser(`${props.etat.noms?.[adresse] || ""} ${adresse}`).includes(
        terme(),
      ),
    ),
  );
  let champ!: HTMLInputElement;
  let periode!: HTMLSelectElement;
  async function ajouter(e: SubmitEvent) {
    e.preventDefault();
    const valeur = cible().trim();
    if (!valeur) return;
    if (await props.ajouter(valeur, Number(periode.value) as Periode)) {
      saisir("");
      champ.focus();
    }
  }
  return (
    <>
      <form class={styles.ajout} onSubmit={ajouter}>
        <input
          ref={champ}
          type="search"
          aria-label={t("recyclingTarget")}
          placeholder={t("recyclingFind")}
          autocomplete="off"
          value={cible()}
          onInput={(e) => saisir(e.currentTarget.value)}
        />
        <div class={styles.confirmer} hidden={!terme()}>
          <label>
            {t("recyclingAfter")}
            <select ref={periode}>
              <Periodes />
            </select>
          </label>
          <button type="submit" class={styles.action}>
            {t("recyclingAdd")}
          </button>
          <button
            type="button"
            class={styles.annuler}
            onClick={() => {
              saisir("");
              champ.focus();
            }}
          >
            {t("cancel")}
          </button>
        </div>
      </form>
      <Show when={suggestions().length}>
        <p class={styles.indice}>
          {t(terme() ? "recyclingMatches" : "recyclingSuggestions")}
        </p>
        <ul class={styles.liste}>
          <For each={suggestions()}>
            {(adresse) => (
              <li>
                <Correspondant
                  adresse={adresse}
                  nom={props.etat.noms?.[adresse]}
                />
                <button
                  class={styles.configurer}
                  aria-label={`${t("recyclingSetup")} ${adresse}`}
                  type="button"
                  onClick={() => {
                    saisir(adresse);
                    queueMicrotask(() => periode.focus());
                  }}
                >
                  <Recycle />
                  {t("recyclingSetup")}
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}

export default function Recyclage(props: { acces?: AccesRecyclage }) {
  const acces = props.acces ?? recyclage;
  const [etat, publier] = createSignal<EtatRecyclage>();
  const [echec, signaler] = createSignal<CleLibelle>();
  const [annonce, annoncer] = createSignal("");
  const [enCours, attendre] = createSignal(false);
  async function charger() {
    signaler(undefined);
    try {
      publier(await acces.lire());
    } catch {
      signaler("recyclingUnavailable");
    }
  }
  onSettled(() => void charger());
  async function regler(
    genre: "flux" | "adresse" | "domaine",
    valeur: string,
    jours: Periode | null,
  ) {
    annoncer("");
    signaler(undefined);
    attendre(true);
    try {
      const aussitot = await acces.regler(genre, valeur, jours);
      annoncer(
        aussitot
          ? `${t("recyclingSaved")} ${aussitot} ${t(aussitot === 1 ? "recyclingNowOne" : "recyclingNowMany")}`
          : t("recyclingSaved"),
      );
      await charger();
      return true;
    } catch (erreur) {
      signaler(
        erreur instanceof ApiError && erreur.status === 422
          ? "recyclingInvalid"
          : "recyclingUnavailable",
      );
      return false;
    } finally {
      attendre(false);
    }
  }
  return (
    <main class={`${layout.defilement} ${styles.fond}`}>
      <div class={styles.centre}>
        <header class={styles.bandeau}>
          <a class={styles.compte} href="/compte">
            <Icone nom="chevron" libelle={t("back")} />
            {t("recyclingAccount")}
          </a>
          <Recycle />
          <h1>{t("recyclingTitle")}</h1>
          <p>{t("recyclingIntro")}</p>
        </header>
        <p class={styles.statut} role="status">
          {annonce()}
        </p>
        <Show when={echec()}>
          {(erreur) => (
            <p class={styles.erreur} role="alert">
              {t(erreur())}{" "}
              <button type="button" onClick={() => void charger()}>
                {t("retry")}
              </button>
            </p>
          )}
        </Show>
        <Show when={etat()}>
          {(lu) => (
            <fieldset class={styles.reglages} disabled={enCours()}>
              <section
                class={`${styles.carte} ${styles.flux}`}
                aria-labelledby="recyclage-flux"
              >
                <div class={styles.identite}>
                  <span class={styles.livre} aria-hidden="true">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 28 28"
                      fill="currentColor"
                    >
                      <path d="M1 4c5 0 9 1 12 4v17c-3-3-7-4-12-4zm14 3 7-5v17l-7 5zm2 18 7-5V5l3-1v17c-4 0-7 1-10 4Z" />
                    </svg>
                  </span>
                  <div>
                    <h2 id="recyclage-flux">{t("feed")}</h2>
                    <span>{t("recyclingFeedDescription")}</span>
                  </div>
                </div>
                <ChoixPeriode
                  libelle={t("recyclingFeed")}
                  valeur={lu().flux}
                  choisir={(jours) => void regler("flux", "", jours)}
                />
              </section>
              <section
                class={styles.carte}
                aria-labelledby="recyclage-correspondants"
              >
                <h2 id="recyclage-correspondants">{t("recyclingContacts")}</h2>
                <ul class={styles.liste}>
                  <For each={lu().regles}>
                    {(regle) => (
                      <li>
                        <Correspondant adresse={regle.cible} />
                        <ChoixPeriode
                          libelle={regle.cible}
                          valeur={regle.jours}
                          choisir={(jours) =>
                            void regler(regle.genre, regle.cible, jours)
                          }
                        />
                      </li>
                    )}
                  </For>
                </ul>
                <Ajout
                  etat={lu()}
                  ajouter={(valeur, jours) =>
                    regler(
                      /^[^@\s]+@/.test(valeur) ? "adresse" : "domaine",
                      valeur,
                      jours,
                    )
                  }
                />
              </section>
            </fieldset>
          )}
        </Show>
        <section class={styles.questions} aria-labelledby="recyclage-questions">
          <h2 id="recyclage-questions">{t("recyclingQuestions")}</h2>
          <For each={QUESTIONS}>
            {([question, reponse]) => (
              <details>
                <summary>{t(question)}</summary>
                <p>{t(reponse)}</p>
              </details>
            )}
          </For>
          <a href="/recyclage/presentation">{t("recyclingRead")}</a>
        </section>
      </div>
    </main>
  );
}

/**
 * « Ne pas recycler automatiquement », dans le menu Plus d’un fil : il l’exclut du
 * recyclage, même dans le Flux ou chez un contact recyclé. L’état se lit à l’ouverture.
 */
export function ExclusionRecyclage(props: {
  fil: string;
  acces?: AccesRecyclage;
}) {
  const acces = props.acces ?? recyclage;
  const preparer = useContext(ConfirmerGeste);
  const [exclu, retenir] = createSignal<boolean>();
  onSettled(() => {
    void acces.exclu(props.fil).then(retenir, () => {});
  });
  async function basculer() {
    const confirmer = preparer();
    const voulu = !exclu();
    retenir(voulu);
    try {
      const confirme = await acces.exclure(props.fil, voulu);
      retenir(confirme);
      // Le menu se replie après le geste : l’annonce dit ce qu’il a fait.
      confirmer({
        avis: confirme ? "recyclingExcluded" : "recyclingIncluded",
      });
    } catch {
      retenir(!voulu);
    }
  }
  return (
    <button
      type="button"
      aria-pressed={exclu() ? "true" : "false"}
      disabled={exclu() === undefined}
      onClick={() => void basculer()}
    >
      <Symbole nom="recyclage" libelle={t("recyclingExclude")} />
      {t("recyclingExclude")}
    </button>
  );
}
