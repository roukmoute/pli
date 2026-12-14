import {
  createSignal,
  createUniqueId,
  For,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import { t } from "../i18n";
import type { Trousseau } from "../pgp/trousseau";
import { ApiError } from "../sync/api";
import {
  type AccesIdentites,
  DELAIS_ANNULATION,
  type Format,
  type PreferencesRedaction,
  type Reglages,
  type ReglagesRedaction,
  type Signature,
} from "../sync/identites";
import { creerKdrive, type Kdrive } from "../sync/kdrive";
import { creerModeles, type Modeles } from "../sync/modeles";
import type { SourcePreferences } from "../sync/preferences";
import { ClesPgp } from "./ClesPgp";
import layout from "./courrier.module.css";
import { type AccesReglagesFederation, ReglagesFederation } from "./Federation";
import { ReglagesKdrive } from "./Kdrive";
import { ReglagesModeles } from "./Modeles";
import { ReglagesPreferences } from "./Preferences";
import styles from "./reglages.module.css";

const Editeur = lazy(() => import("./Editeur"));

/** Deux réglages de rédaction identiques ; un délai absent vaut zéro. */
function memesPreferences(a: PreferencesRedaction, b: PreferencesRedaction) {
  return (
    a.format === b.format &&
    a.raccourci_envoi === b.raccourci_envoi &&
    (a.delai_annulation ?? 0) === (b.delai_annulation ?? 0)
  );
}

/** Ce que l’écran laisse modifier d’une identité. */
interface Saisie {
  id: number;
  adresse: string;
  nom: string;
  signature: Signature;
}

type Issue = "enregistre" | "refuse" | "panne";

// HTML de départ de l’éditeur : une signature sans HTML reprend son texte.
function htmlDeSignature(signature: Signature) {
  return (
    signature.html ||
    signature.texte
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("\n", "<br>")
  );
}

const meme = (saisie: Saisie, signature: Signature, nom: string) =>
  saisie.nom === nom &&
  saisie.signature.texte === signature.texte &&
  saisie.signature.html === signature.html;

function Formulaire(props: {
  depart: Reglages;
  reglages: ReglagesRedaction;
  acces: AccesIdentites;
}) {
  const [saisies, saisir] = createSignal<Saisie[]>(
    props.depart.identites.map(({ id, adresse, nom, signature }) => ({
      id,
      adresse,
      nom,
      signature,
    })),
  );
  const [format, choisirFormat] = createSignal<Format>(
    props.depart.preferences.format,
  );
  const [raccourci, choisirRaccourci] = createSignal(
    props.depart.preferences.raccourci_envoi,
  );
  const [delai, choisirDelai] = createSignal(
    props.depart.preferences.delai_annulation ?? 0,
  );
  // Une liste nommée par son seul libellé, sans l’option choisie.
  const listeDelai = createUniqueId();
  const [issue, annoncer] = createSignal<Issue | null>(null);
  const [occupe, occuper] = createSignal(false);
  // Derniers réglages enregistrés : seuls les changements partent au serveur.
  let enregistres = props.depart;
  function modifier(id: number, partiel: Partial<Saisie>) {
    saisir((liste) =>
      liste.map((s) => (s.id === id ? { ...s, ...partiel } : s)),
    );
    annoncer(null);
  }
  async function enregistrer() {
    occuper(true);
    annoncer(null);
    try {
      const identites = [];
      for (const saisie of saisies()) {
        const avant = enregistres.identites.find((i) => i.id === saisie.id);
        identites.push(
          avant && meme(saisie, avant.signature, avant.nom)
            ? avant
            : await props.acces.modifier(
                saisie.id,
                saisie.nom,
                saisie.signature,
              ),
        );
      }
      const voulues = {
        format: format(),
        raccourci_envoi: raccourci(),
        delai_annulation: delai(),
      };
      const avant = enregistres.preferences;
      const preferences = memesPreferences(avant, voulues)
        ? avant
        : await props.acces.regler(voulues);
      enregistres = { identites, preferences };
      props.reglages.remplacer(enregistres);
      annoncer("enregistre");
    } catch (erreur) {
      annoncer(
        erreur instanceof ApiError && erreur.status === 422
          ? "refuse"
          : "panne",
      );
    } finally {
      occuper(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void enregistrer();
      }}
    >
      <For each={saisies()} keyed={(s) => s.id}>
        {(saisie) => (
          <fieldset class={styles.section}>
            <legend>
              {t("identitySettings")} · {saisie().adresse}
            </legend>
            <label class={styles.champ}>
              {t("displayName")}
              <input
                type="text"
                maxlength={100}
                value={saisie().nom}
                onInput={(e) =>
                  modifier(saisie().id, { nom: e.currentTarget.value })
                }
              />
            </label>
            <p class={styles.aide}>{t("signatureHelp")}</p>
            <Loading fallback={<p role="status">{t("editorLoading")}</p>}>
              <Editeur
                libelle={t("signature")}
                initial={htmlDeSignature(saisie().signature)}
                changer={(html, texte) =>
                  modifier(saisie().id, { signature: { html, texte } })
                }
              />
            </Loading>
          </fieldset>
        )}
      </For>
      <fieldset class={styles.section}>
        <legend>{t("composeSettings")}</legend>
        <fieldset class={styles.champ}>
          <legend>{t("composeFormat")}</legend>
          <label class={styles.choix}>
            <input
              type="radio"
              name="format"
              value="html"
              checked={format() === "html"}
              onChange={() => {
                choisirFormat("html");
                annoncer(null);
              }}
            />
            {t("formatHtml")}
          </label>
          <label class={styles.choix}>
            <input
              type="radio"
              name="format"
              value="texte"
              checked={format() === "texte"}
              onChange={() => {
                choisirFormat("texte");
                annoncer(null);
              }}
            />
            {t("formatText")}
          </label>
        </fieldset>
        <label class={styles.choix}>
          <input
            type="checkbox"
            checked={raccourci()}
            onChange={(e) => {
              choisirRaccourci(e.currentTarget.checked);
              annoncer(null);
            }}
          />
          {t("sendShortcut")}
        </label>
        <div class={styles.champ}>
          <label for={listeDelai}>{t("undoDelay")}</label>
          <select
            id={listeDelai}
            onChange={(e) => {
              choisirDelai(Number(e.currentTarget.value));
              annoncer(null);
            }}
          >
            <For each={DELAIS_ANNULATION}>
              {(secondes) => (
                <option value={secondes} selected={secondes === delai()}>
                  {secondes
                    ? `${secondes} ${t("undoDelaySeconds")}`
                    : t("undoDelayOff")}
                </option>
              )}
            </For>
          </select>
        </div>
      </fieldset>
      <div class={styles.pied}>
        <Bouton type="submit" disabled={occupe()}>
          {t("saveSettings")}
        </Bouton>
        <Switch>
          <Match when={issue() === "enregistre"}>
            <p role="status">{t("settingsSaved")}</p>
          </Match>
          <Match when={issue() === "refuse"}>
            <p role="alert">{t("settingsRefused")}</p>
          </Match>
          <Match when={issue() === "panne"}>
            <p role="alert">{t("settingsUnavailable")}</p>
          </Match>
        </Switch>
      </div>
    </form>
  );
}

/** Réglages de la boîte affichée : son identité, sa signature et sa façon d’écrire. */
export default function EcranReglages(props: {
  reglages: ReglagesRedaction;
  /** Accès à l’API, remplaçable dans les tests. */
  acces?: AccesIdentites;
  /** Clés OpenPGP de la boîte, gardées dans ce navigateur. */
  trousseau?: Trousseau;
  /** Préférences du compte et apparence de cet appareil. */
  preferences?: SourcePreferences;
  /** Modèles du compte, remplaçables dans les tests. */
  modeles?: Modeles;
  /** kDrive de la boîte, remplaçable dans les tests. */
  kdrive?: Kdrive;
  /** Fournisseur d’identité, remplaçable dans les tests. */
  federation?: AccesReglagesFederation;
}) {
  onSettled(() => void props.reglages.charger());
  // Créés une fois : une prop se relit à chaque accès, et recréerait la liste.
  const modeles = props.modeles ?? creerModeles();
  const kdrive = props.kdrive ?? creerKdrive();
  const lus = () => {
    const etat = props.reglages.etat();
    return etat.statut === "pret" ? etat.valeur : undefined;
  };
  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("settings")}</h1>
        </header>
        <p>{t("settingsIntro")}</p>
        <Switch>
          <Match when={props.reglages.etat().statut === "erreur"}>
            <p role="alert">{t("settingsUnavailable")}</p>
          </Match>
          {/* Le formulaire ne se remonte pas quand ses réglages enregistrés reviennent. */}
          <Match when={lus()}>
            {(depart) => (
              <>
                <Formulaire
                  depart={depart()}
                  reglages={props.reglages}
                  acces={props.acces ?? props.reglages.acces}
                />
                <Show when={props.preferences}>
                  {(preferences) => (
                    <ReglagesPreferences source={preferences()} />
                  )}
                </Show>
                <ReglagesModeles modeles={modeles} />
                <ReglagesKdrive kdrive={kdrive} />
                <ReglagesFederation acces={props.federation} />
                <Show when={props.trousseau}>
                  {(trousseau) => (
                    <ClesPgp
                      identites={depart().identites}
                      trousseau={trousseau()}
                    />
                  )}
                </Show>
              </>
            )}
          </Match>
          <Match when={props.reglages.etat().statut === "chargement"}>
            <p role="status">{t("settingsLoading")}</p>
          </Match>
        </Switch>
      </div>
    </main>
  );
}
