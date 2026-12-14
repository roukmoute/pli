import { createSignal, For, onSettled, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import { formateur } from "../i18n/dates";
import { ApiError } from "../sync/api";
import {
  type AccesKdrive,
  kdrive as accesKdrive,
  type ElementKdrive,
  type Kdrive,
} from "../sync/kdrive";
import { Dialogue } from "./Archives";
import styles from "./kdrive.module.css";
import { ecrireTaille } from "./taille";

/** Le dossier racine d’un kDrive. */
const RACINE = 1;

const REFUS: Record<string, CleLibelle> = {
  acces_revoque: "kdriveRevoked",
  introuvable: "kdriveNotFound",
  integration_desactivee: "kdriveDisabled",
  kdrive_non_lie: "kdriveNotLinked",
  requete_invalide: "kdriveInvalid",
};

/** Ce que l’écran dit d’un échec de kDrive ; sans code connu, que le service ne répond pas. */
export function messageKdrive(erreur: unknown) {
  const cle = erreur instanceof ApiError ? REFUS[erreur.code] : undefined;
  return t(cle ?? "kdriveDown");
}

/**
 * Choix d’un fichier du kDrive lié : on parcourt ses dossiers, page après page, puis on
 * choisit un fichier, que la rédaction joint en copie figée. Un fichier que l’antivirus
 * d’Infomaniak signale ne se choisit pas.
 */
export function ChoixKdrive(props: {
  choisir: (element: ElementKdrive) => void;
  fermer: () => void;
  acces?: AccesKdrive;
}) {
  const acces = props.acces ?? accesKdrive;
  const [chemin, suivre] = createSignal([{ id: RACINE, nom: t("kdriveRoot") }]);
  const [elements, garder] = createSignal<ElementKdrive[]>([]);
  const [suite, poursuivre] = createSignal<string | null>(null);
  const [etat, changer] = createSignal<"chargement" | "pret" | "erreur">(
    "chargement",
  );
  const [erreur, signaler] = createSignal("");
  let demande = 0;
  async function charger(dossier: number, curseur?: string) {
    const ici = ++demande;
    changer("chargement");
    try {
      const page = await acces.parcourir(dossier, curseur);
      if (ici !== demande) return;
      garder((avant) =>
        curseur ? [...avant, ...page.elements] : page.elements,
      );
      poursuivre(page.suite);
      changer("pret");
    } catch (echec) {
      if (ici !== demande) return;
      signaler(messageKdrive(echec));
      changer("erreur");
    }
  }
  const ici = () => chemin()[chemin().length - 1];
  // Le chemin écrit ne se relit qu’après son vidage : le dossier ouvert vient du calcul.
  function ouvrir(rang: number, dossier?: ElementKdrive) {
    const parcours = chemin().slice(0, rang + 1);
    const suivant = dossier
      ? [...parcours, { id: dossier.id, nom: dossier.nom }]
      : parcours;
    suivre(suivant);
    garder([]);
    void charger(suivant[suivant.length - 1].id);
  }
  onSettled(() => {
    void charger(RACINE);
  });
  return (
    <Dialogue
      titre={t("kdriveAttach")}
      renoncer={props.fermer}
      fermeture={t("cancel")}
    >
      <nav aria-label={t("kdrivePath")}>
        <ol class={styles.chemin}>
          <For each={chemin()}>
            {(repere, rang) => (
              <li>
                <button
                  type="button"
                  aria-current={
                    rang() === chemin().length - 1 ? "page" : undefined
                  }
                  onClick={() => ouvrir(rang())}
                >
                  {repere.nom}
                </button>
              </li>
            )}
          </For>
        </ol>
      </nav>
      <Show when={etat() === "erreur"}>
        <p role="alert">{erreur()}</p>
      </Show>
      <Show when={etat() === "chargement" && !elements().length}>
        <p role="status">{t("kdriveLoading")}</p>
      </Show>
      <Show when={etat() === "pret" && !elements().length}>
        <p>{t("kdriveEmpty")}</p>
      </Show>
      <Show when={elements().length}>
        <ul class={styles.elements} aria-label={t("kdriveEntries")}>
          <For each={elements()} keyed={(element) => element.id}>
            {(element) => (
              <li data-genre={element().dossier ? "dossier" : "fichier"}>
                <Show
                  when={element().dossier}
                  fallback={
                    <>
                      <button
                        type="button"
                        disabled={element().signale}
                        onClick={() => props.choisir(element())}
                      >
                        {element().nom}
                      </button>
                      <span>
                        {element().signale
                          ? t("kdriveFlagged")
                          : ecrireTaille(element().taille ?? 0)}
                      </span>
                    </>
                  }
                >
                  <button
                    type="button"
                    aria-label={`${t("kdriveFolder")} ${element().nom}`}
                    onClick={() => ouvrir(chemin().length - 1, element())}
                  >
                    {element().nom}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={suite()}>
        {(curseur) => (
          <button
            type="button"
            disabled={etat() === "chargement"}
            onClick={() => void charger(ici().id, curseur())}
          >
            {t("kdriveMore")}
          </button>
        )}
      </Show>
    </Dialogue>
  );
}

const ETATS: Record<string, CleLibelle> = {
  pret: "kdriveReady",
  revoque: "kdriveRevokedState",
  introuvable: "kdriveGone",
  indisponible: "kdriveDownState",
};

const jours = formateur({ dateStyle: "long" });

/**
 * kDrive dans les réglages de la boîte : le lier par un jeton d’API, voir le kDrive lié,
 * les autorisations accordées et ce qu’en dit le service, puis le délier. Désactivé par
 * l’administration, kDrive n’y paraît pas.
 */
export function ReglagesKdrive(props: { kdrive: Kdrive }) {
  // Lu une fois : une prop se relit à chaque accès.
  const kdrive = props.kdrive;
  const [panne, tomber] = createSignal(false);
  const [refus, refuser] = createSignal("");
  const [occupe, occuper] = createSignal(false);
  onSettled(() => {
    kdrive.charger().catch(() => tomber(true));
  });
  async function agir(operation: () => Promise<void>) {
    occuper(true);
    refuser("");
    try {
      await operation();
    } catch (erreur) {
      refuser(messageKdrive(erreur));
    } finally {
      occuper(false);
    }
  }
  return (
    <Show
      when={kdrive.etat()}
      fallback={
        <Show
          when={panne()}
          fallback={<p role="status">{t("kdriveLoading")}</p>}
        >
          <p role="alert">{t("kdriveUnavailableSettings")}</p>
        </Show>
      }
    >
      {(etat) => (
        <Show when={etat().active}>
          <section class={styles.reglages} aria-labelledby="titre-kdrive">
            <h2 id="titre-kdrive">{t("kdriveTitle")}</h2>
            <p>{t("kdriveIntro")}</p>
            <Show when={refus()}>
              <p role="alert">{refus()}</p>
            </Show>
            <Show when={etat().liaison}>
              {(liaison) => (
                <div class={styles.liaison}>
                  <p>
                    {t("kdriveLinked")} <strong>{liaison().nom}</strong> (
                    {t("kdriveNumber")} {liaison().drive}),{" "}
                    {t("kdriveLinkedOn")}{" "}
                    {jours().format(new Date(liaison().lie_a * 1000))}.
                  </p>
                  <p>{t("kdriveGranted")}</p>
                  <p
                    role={liaison().etat === "pret" ? undefined : "alert"}
                    data-etat={liaison().etat}
                  >
                    {t(ETATS[liaison().etat])}
                  </p>
                  <button
                    type="button"
                    disabled={occupe()}
                    onClick={() => void agir(() => kdrive.delier())}
                  >
                    {t("kdriveUnlink")}
                  </button>
                </div>
              )}
            </Show>
            <Show when={etat().liaison?.etat !== "pret"}>
              <form
                class={styles.formulaire}
                aria-label={t("kdriveLink")}
                onSubmit={(e) => {
                  e.preventDefault();
                  const champs = new FormData(e.currentTarget);
                  const jeton = String(champs.get("jeton") ?? "").trim();
                  const drive = Number(champs.get("drive"));
                  void agir(() => kdrive.lier(jeton, drive));
                }}
              >
                <p>{t("kdriveTokenHelp")}</p>
                <label>
                  {t("kdriveToken")}
                  <input
                    name="jeton"
                    type="password"
                    autocomplete="off"
                    required
                  />
                </label>
                <label>
                  {t("kdriveId")}
                  <input
                    name="drive"
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={etat().liaison?.drive ?? ""}
                  />
                </label>
                <button type="submit" disabled={occupe()}>
                  {t("kdriveLink")}
                </button>
              </form>
            </Show>
          </section>
        </Show>
      )}
    </Show>
  );
}
