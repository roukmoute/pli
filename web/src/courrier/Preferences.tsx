import type { JSX } from "@solidjs/web";
import {
  createSignal,
  createUniqueId,
  For,
  Match,
  onSettled,
  Switch,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import { ApiError } from "../sync/api";
import { fuseaux } from "../sync/fuseaux";
import {
  type ChoixAppareil,
  type ChoixDuCompte,
  choixDe,
  type Etat,
  ecrireAppareil,
  lireAppareil,
  type Preferences,
  type SourcePreferences,
} from "../sync/preferences";
import styles from "./reglages.module.css";

type Issue = "enregistre" | "refuse" | "verrouille" | "panne";

/** Une valeur de liste, et la clé de son libellé. */
type Options<T extends string> = readonly (readonly [T, CleLibelle])[];

const LANGUES: Options<"fr" | "en"> = [
  ["fr", "prefLanguageFr"],
  ["en", "prefLanguageEn"],
];
const FORMATS: Options<"24h" | "12h"> = [
  ["24h", "prefTime24"],
  ["12h", "prefTime12"],
];
const THEMES: Options<"clair" | "sombre" | "systeme"> = [
  ["clair", "themeLight"],
  ["sombre", "themeDark"],
  ["systeme", "themeSystem"],
];
const LARGEURS: Options<"normale" | "large"> = [
  ["normale", "widthNormal"],
  ["large", "widthWide"],
];
const DENSITES: Options<"confortable" | "compacte"> = [
  ["confortable", "densityComfortable"],
  ["compacte", "densityCompact"],
];

/** D’où vient la valeur d’un réglage, et quand un changement prend effet. */
function origine(
  etat: Etat<unknown>,
  propre: boolean,
  appareil: boolean,
  prochaineSession = false,
) {
  const source: CleLibelle = !etat.modifiable
    ? "prefLocked"
    : !propre
      ? "prefInherited"
      : appareil
        ? "prefOwnDevice"
        : "prefOwnAccount";
  return `${t(source)} · ${t(prochaineSession ? "prefNextSession" : "prefNow")}`;
}

/** Un réglage : son libellé, sa commande, et son origine lue avec elle. */
function Champ(props: {
  libelle: CleLibelle;
  origine: string;
  children: (id: string, aide: string) => JSX.Element;
}) {
  const id = createUniqueId();
  const aide = createUniqueId();
  return (
    <div class={styles.champ}>
      <label for={id}>{t(props.libelle)}</label>
      {props.children(id, aide)}
      <small id={aide} class={styles.aide}>
        {props.origine}
      </small>
    </div>
  );
}

/** Liste d’options dont la première, vide, garde la valeur de l’instance. */
function Liste<T extends string>(props: {
  id: string;
  aide: string;
  options: Options<T>;
  valeur: T | null | undefined;
  heritee: string;
  modifiable: boolean;
  choisir: (valeur: T | null) => void;
}) {
  return (
    <select
      id={props.id}
      aria-describedby={props.aide}
      disabled={!props.modifiable}
      onChange={(e) => props.choisir((e.currentTarget.value || null) as T)}
    >
      <option value="" selected={props.valeur == null}>
        {t("prefInherited")} ({props.heritee})
      </option>
      <For each={props.options}>
        {([valeur, cle]) => (
          <option value={valeur} selected={props.valeur === valeur}>
            {t(cle)}
          </option>
        )}
      </For>
    </select>
  );
}

const libelle = <T extends string>(options: Options<T>, valeur: T) =>
  t(options.find(([v]) => v === valeur)?.[1] ?? options[0][1]);

function Formulaire(props: {
  depart: Preferences;
  source: SourcePreferences;
  stockage: Storage;
}) {
  const [compte, choisir] = createSignal<ChoixDuCompte>(choixDe(props.depart));
  const [appareil, regler] = createSignal<ChoixAppareil>(
    lireAppareil(props.stockage),
  );
  const [issue, annoncer] = createSignal<Issue | null>(null);
  const [occupe, occuper] = createSignal(false);
  const vue = () => props.source.valeur() ?? props.depart;
  function changer(partiel: ChoixDuCompte) {
    choisir((avant) => ({ ...avant, ...partiel }));
    annoncer(null);
  }
  function changerAppareil(partiel: ChoixAppareil) {
    regler((avant) => ({ ...avant, ...partiel }));
    annoncer(null);
  }
  async function enregistrer() {
    occuper(true);
    annoncer(null);
    try {
      const nouvelles = await props.source.acces.regler(compte());
      ecrireAppareil(appareil(), props.stockage);
      props.source.remplacer(nouvelles);
      annoncer("enregistre");
    } catch (erreur) {
      const code = erreur instanceof ApiError && erreur.code;
      annoncer(
        code === "reglage_verrouille"
          ? "verrouille"
          : code === "reglage_invalide"
            ? "refuse"
            : "panne",
      );
    } finally {
      occuper(false);
    }
  }
  return (
    <form
      aria-label={t("preferences")}
      onSubmit={(e) => {
        e.preventDefault();
        void enregistrer();
      }}
    >
      <h2>{t("preferences")}</h2>
      <p>{t("prefsIntro")}</p>
      <fieldset class={styles.section}>
        <legend>{t("prefsAccount")}</legend>
        <Champ
          libelle="prefLanguage"
          origine={origine(vue().langue, compte().langue != null, false)}
        >
          {(id, aide) => (
            <Liste
              id={id}
              aide={aide}
              options={LANGUES}
              valeur={compte().langue}
              heritee={libelle(LANGUES, vue().langue.valeur)}
              modifiable={vue().langue.modifiable}
              choisir={(langue) => changer({ langue })}
            />
          )}
        </Champ>
        <Champ
          libelle="prefTimeZone"
          origine={origine(vue().fuseau, compte().fuseau != null, false)}
        >
          {(id, aide) => (
            <select
              id={id}
              aria-describedby={aide}
              onChange={(e) =>
                changer({ fuseau: e.currentTarget.value || null })
              }
            >
              <option value="" selected={compte().fuseau == null}>
                {t("prefDeviceZone")}
              </option>
              <For each={fuseaux()}>
                {(nom) => (
                  <option value={nom} selected={compte().fuseau === nom}>
                    {nom}
                  </option>
                )}
              </For>
            </select>
          )}
        </Champ>
        <Champ
          libelle="prefTimeFormat"
          origine={origine(
            vue().format_horaire,
            compte().format_horaire != null,
            false,
          )}
        >
          {(id, aide) => (
            <Liste
              id={id}
              aide={aide}
              options={FORMATS}
              valeur={compte().format_horaire}
              heritee={libelle(FORMATS, vue().format_horaire.valeur)}
              modifiable={vue().format_horaire.modifiable}
              choisir={(format_horaire) => changer({ format_horaire })}
            />
          )}
        </Champ>
        <Champ
          libelle="prefPageSize"
          origine={origine(
            vue().lignes_par_page,
            compte().lignes_par_page != null,
            false,
            true,
          )}
        >
          {(id, aide) => (
            <input
              id={id}
              aria-describedby={aide}
              type="number"
              min="1"
              max="100"
              placeholder={String(vue().lignes_par_page.valeur)}
              disabled={!vue().lignes_par_page.modifiable}
              value={compte().lignes_par_page ?? ""}
              onInput={(e) => {
                const saisie = e.currentTarget.value.trim();
                changer({ lignes_par_page: saisie ? Number(saisie) : null });
              }}
            />
          )}
        </Champ>
        <label class={styles.choix}>
          <input
            type="checkbox"
            checked={compte().lu_a_l_ouverture ?? vue().lu_a_l_ouverture.valeur}
            onChange={(e) =>
              changer({ lu_a_l_ouverture: e.currentTarget.checked })
            }
          />
          {t("prefMarkRead")}
        </label>
        <label class={styles.choix}>
          <input
            type="checkbox"
            checked={compte().lecture_en_serie ?? vue().lecture_en_serie.valeur}
            onChange={(e) =>
              changer({ lecture_en_serie: e.currentTarget.checked })
            }
          />
          {t("prefSerialReading")}
        </label>
      </fieldset>
      <fieldset class={styles.section}>
        <legend>{t("prefsDevice")}</legend>
        <Champ
          libelle="prefTheme"
          origine={origine(vue().theme, appareil().theme != null, true)}
        >
          {(id, aide) => (
            <Liste
              id={id}
              aide={aide}
              options={THEMES}
              valeur={appareil().theme}
              heritee={libelle(THEMES, vue().theme.valeur)}
              modifiable={vue().theme.modifiable}
              choisir={(theme) =>
                changerAppareil({ theme: theme ?? undefined })
              }
            />
          )}
        </Champ>
        <Champ
          libelle="prefReadingWidth"
          origine={origine(
            vue().largeur_lecture,
            appareil().largeur_lecture != null,
            true,
          )}
        >
          {(id, aide) => (
            <Liste
              id={id}
              aide={aide}
              options={LARGEURS}
              valeur={appareil().largeur_lecture}
              heritee={libelle(LARGEURS, vue().largeur_lecture.valeur)}
              modifiable={vue().largeur_lecture.modifiable}
              choisir={(largeur) =>
                changerAppareil({ largeur_lecture: largeur ?? undefined })
              }
            />
          )}
        </Champ>
        <Champ
          libelle="prefDensity"
          origine={origine(vue().densite, appareil().densite != null, true)}
        >
          {(id, aide) => (
            <Liste
              id={id}
              aide={aide}
              options={DENSITES}
              valeur={appareil().densite}
              heritee={libelle(DENSITES, vue().densite.valeur)}
              modifiable={vue().densite.modifiable}
              choisir={(densite) =>
                changerAppareil({ densite: densite ?? undefined })
              }
            />
          )}
        </Champ>
      </fieldset>
      <div class={styles.pied}>
        <Bouton type="submit" disabled={occupe()}>
          {t("prefsSave")}
        </Bouton>
        <Switch>
          <Match when={issue() === "enregistre"}>
            <p role="status">{t("prefsSaved")}</p>
          </Match>
          <Match when={issue() === "refuse"}>
            <p role="alert">{t("prefsRefused")}</p>
          </Match>
          <Match when={issue() === "verrouille"}>
            <p role="alert">{t("prefsLocked")}</p>
          </Match>
          <Match when={issue() === "panne"}>
            <p role="alert">{t("prefsUnavailable")}</p>
          </Match>
        </Switch>
      </div>
    </form>
  );
}

/** Préférences du compte et apparence de cet appareil, sous les réglages de la boîte. */
export function ReglagesPreferences(props: {
  source: SourcePreferences;
  /** Stockage de l’appareil, remplaçable dans les tests. */
  stockage?: Storage;
}) {
  onSettled(() => void props.source.charger());
  const lues = () => {
    const etat = props.source.etat();
    return etat.statut === "pret" ? etat.valeur : undefined;
  };
  return (
    <Switch>
      <Match when={props.source.etat().statut === "erreur"}>
        <p role="alert">{t("prefsUnavailable")}</p>
      </Match>
      <Match when={lues()}>
        {(depart) => (
          <Formulaire
            depart={depart()}
            source={props.source}
            stockage={props.stockage ?? localStorage}
          />
        )}
      </Match>
      <Match when={props.source.etat().statut === "chargement"}>
        <p role="status">{t("prefsLoading")}</p>
      </Match>
    </Switch>
  );
}
