import { createSignal, For, onSettled, Show } from "solid-js";
import { annonces } from "../components/Annonces";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import {
  type AccesRecyclage,
  type EtatRecyclage,
  PERIODES,
  type Periode,
  recyclage,
} from "../sync/recyclage";
import layout from "./courrier.module.css";

const NOMS_PERIODES: Record<Periode, CleLibelle> = {
  30: "recycling30",
  90: "recycling90",
  730: "recycling730",
};

/** Choix d’une période de recyclage ; la valeur vide ne recycle pas. */
function ChoixPeriode(props: {
  libelle: string;
  valeur: Periode | null;
  choisir: (jours: Periode | null) => void;
}) {
  return (
    <label class={layout.choixPeriode}>
      <span>{props.libelle}</span>
      <select
        value={props.valeur ?? ""}
        onChange={(e) => {
          const valeur = e.currentTarget.value;
          props.choisir(valeur ? (Number(valeur) as Periode) : null);
        }}
      >
        <option value="">{t("recyclingNever")}</option>
        <For each={PERIODES}>
          {(jours) => <option value={jours}>{t(NOMS_PERIODES[jours])}</option>}
        </For>
      </select>
    </label>
  );
}

// Questions de la page, comme chez HEY : ce que le recyclage fait, et ne fait pas.
const QUESTIONS: readonly (readonly [CleLibelle, CleLibelle])[] = [
  ["recyclingFaqTrash", "recyclingFaqTrashAnswer"],
  ["recyclingFaqClock", "recyclingFaqClockAnswer"],
  ["recyclingFaqDomains", "recyclingFaqDomainsAnswer"],
  ["recyclingFaqConflicts", "recyclingFaqConflictsAnswer"],
  ["recyclingFaqExclude", "recyclingFaqExcludeAnswer"],
  ["recyclingFaqFiles", "recyclingFaqFilesAnswer"],
];

/**
 * Page « Recyclage » : le Flux, puis des adresses ou des domaines, se recyclent après 30
 * jours, 90 jours ou 2 ans. Chaque réglage s’annonce, avec les fils qu’il recycle aussitôt.
 */
export default function Recyclage(props: { acces?: AccesRecyclage }) {
  const acces = props.acces ?? recyclage;
  const [etat, publier] = createSignal<EtatRecyclage>();
  const [echec, signaler] = createSignal(false);
  const [annonce, annoncer] = createSignal("");
  const [cible, saisir] = createSignal("");
  async function charger() {
    try {
      publier(await acces.lire());
    } catch {
      signaler(true);
    }
  }
  onSettled(() => void charger());
  async function regler(
    genre: "flux" | "adresse" | "domaine",
    valeur: string,
    jours: Periode | null,
  ) {
    annoncer("");
    signaler(false);
    try {
      const aussitot = await acces.regler(genre, valeur, jours);
      annoncer(
        aussitot
          ? `${t("recyclingSaved")} ${aussitot} ${t(aussitot === 1 ? "recyclingNowOne" : "recyclingNowMany")}`
          : t("recyclingSaved"),
      );
      await charger();
    } catch {
      signaler(true);
    }
  }
  // Une saisie avec @ et un nom avant vise une adresse ; sinon, un domaine.
  function ajouter(formulaire: HTMLFormElement) {
    const champs = new FormData(formulaire);
    const valeur = String(champs.get("cible")).trim();
    const jours = Number(champs.get("jours")) as Periode;
    if (!valeur) return;
    const adresse = /^[^@\s]+@/.test(valeur);
    void regler(adresse ? "adresse" : "domaine", valeur, jours).then(() =>
      saisir(""),
    );
  }
  return (
    <main class={layout.defilement}>
      <div class={layout.pageCompte}>
        <h1>{t("recyclingTitle")}</h1>
        <p>{t("recyclingIntro")}</p>
        <p role="status">{annonce()}</p>
        <Show when={echec()}>
          <p role="alert">{t("recyclingUnavailable")}</p>
        </Show>
        <Show when={etat()}>
          {(lu) => (
            <>
              <section
                class={layout.carteCompte}
                aria-labelledby="recyclage-flux"
              >
                <h2 id="recyclage-flux">{t("feed")}</h2>
                <ChoixPeriode
                  libelle={t("recyclingFeed")}
                  valeur={lu().flux}
                  choisir={(jours) => void regler("flux", "", jours)}
                />
              </section>
              <section
                class={layout.carteCompte}
                aria-labelledby="recyclage-correspondants"
              >
                <h2 id="recyclage-correspondants">{t("recyclingContacts")}</h2>
                <ul class={layout.reglesRecyclage}>
                  <For each={lu().regles}>
                    {(regle) => (
                      <li>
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
                <form
                  class={layout.ajoutRecyclage}
                  onSubmit={(e) => {
                    e.preventDefault();
                    ajouter(e.currentTarget);
                  }}
                >
                  <label>
                    {t("recyclingTarget")}
                    <input
                      name="cible"
                      list="recyclage-suggestions"
                      autocomplete="off"
                      value={cible()}
                      onInput={(e) => saisir(e.currentTarget.value)}
                    />
                  </label>
                  <datalist id="recyclage-suggestions">
                    <For each={lu().suggestions}>
                      {(adresse) => <option value={adresse} />}
                    </For>
                  </datalist>
                  <label>
                    {t("recyclingAfter")}
                    <select name="jours">
                      <For each={PERIODES}>
                        {(jours) => (
                          <option value={jours}>
                            {t(NOMS_PERIODES[jours])}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>
                  <button type="submit">{t("recyclingAdd")}</button>
                </form>
                <Show when={lu().suggestions.length}>
                  <p>{t("recyclingSuggestions")}</p>
                  <ul class={layout.suggestionsRecyclage}>
                    <For each={lu().suggestions}>
                      {(adresse) => (
                        <li>
                          <button type="button" onClick={() => saisir(adresse)}>
                            {adresse}
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </section>
              <section aria-labelledby="recyclage-questions">
                <h2 id="recyclage-questions">{t("recyclingQuestions")}</h2>
                <For each={QUESTIONS}>
                  {([question, reponse]) => (
                    <details class={layout.questionRecyclage}>
                      <summary>{t(question)}</summary>
                      <p>{t(reponse)}</p>
                    </details>
                  )}
                </For>
              </section>
            </>
          )}
        </Show>
      </div>
    </main>
  );
}

/**
 * Lettre d’accueil du recyclage, propre à Pli : rien n’est écrit dans la messagerie. Lue,
 * elle ne revient plus pour cette boîte.
 */
export function PresentationRecyclage(props: {
  acces?: AccesRecyclage;
  lue: () => void;
}) {
  const acces = props.acces ?? recyclage;
  onSettled(() => {
    void acces.lirePresentation().then(props.lue, () => {});
  });
  return (
    <main class={layout.defilement}>
      <article class={layout.pageCompte}>
        <p>{t("recyclingLetterFrom")}</p>
        <h1>{t("recyclingLetterTitle")}</h1>
        <p>{t("recyclingLetterBody")}</p>
        <p>{t("recyclingLetterSafety")}</p>
        <p>
          <a href="/recyclage">{t("recyclingLetterLink")}</a>
        </p>
      </article>
    </main>
  );
}

/** Ligne de la lettre d’accueil, en tête de la Réception tant qu’elle n’est pas lue. */
export function LettreRecyclage() {
  return (
    <a
      class={layout.lettreRecyclage}
      href="/recyclage/presentation"
      data-lettre="recyclage"
    >
      <span aria-hidden="true">
        <Icone nom="recyclage" libelle={t("recycling")} />
      </span>
      <span>
        <strong>{t("recyclingLetterFrom")}</strong> · {t("recyclingRow")}
      </span>
    </a>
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
  const [exclu, retenir] = createSignal<boolean>();
  onSettled(() => {
    void acces.exclu(props.fil).then(retenir, () => {});
  });
  async function basculer() {
    const voulu = !exclu();
    retenir(voulu);
    try {
      const confirme = await acces.exclure(props.fil, voulu);
      retenir(confirme);
      // Le menu se replie après le geste : l’annonce dit ce qu’il a fait.
      annonces.annoncer(
        t(confirme ? "recyclingExcluded" : "recyclingIncluded"),
      );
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
      {t("recyclingExclude")}
    </button>
  );
}
