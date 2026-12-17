import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import {
  type AccesLiens,
  liens as accesLiens,
  DUREES,
  type Duree,
  type Lien,
} from "../sync/liens";
import type { EntreeFichier } from "../sync/mes-fichiers";
import { Dialogue } from "./Archives";
import { ALaPlace } from "./BarreRedaction";
import type { Inserer, Insertion } from "./Editeur";
import styles from "./liens.module.css";
import { ChoixMesFichiers } from "./MesFichiers";

const jours = formateur({ dateStyle: "long" });

function date(instant: number) {
  return jours().format(new Date(instant * 1000));
}

/** Échappe un texte pour du HTML. */
function echapper(texte: string) {
  return texte
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Ce que le corps reçoit : le nom du fichier, son adresse en clair, que le texte brut du
 * message garde aussi, et son échéance.
 */
export function insertionDuLien(
  nom: string,
  url: string,
  expireA: number,
): Insertion {
  const precision = `${t("shareLinkLabel")}, ${t("shareLinkUntil")} ${date(expireA)}`;
  const adresse = echapper(url);
  return {
    html: `${echapper(nom)} : <a href="${adresse}">${adresse}</a> (${echapper(precision)})`,
    texte: `${nom} : ${url} (${precision})`,
  };
}

/** L’échéance d’un lien à insérer, et ce que sa portée permet. */
function DialogueEcheance(props: {
  fichier: EntreeFichier;
  occupe: boolean;
  alerte: string;
  valider: (jours: Duree) => void;
  fermer: () => void;
}) {
  return (
    <Dialogue titre={t("shareLinkInsert")} renoncer={props.fermer}>
      <form
        class={styles.echeance}
        onSubmit={(e) => {
          e.preventDefault();
          const choisi = Number(new FormData(e.currentTarget).get("jours"));
          props.valider(DUREES.find((d) => d === choisi) ?? 7);
        }}
      >
        <p>
          <strong>{props.fichier.nom}</strong>
        </p>
        <label>
          {t("shareLinkDuration")}
          <select name="jours">
            <For each={DUREES}>
              {(duree) => (
                <option value={duree} selected={duree === 7}>
                  {duree} {t(duree === 1 ? "shareLinkDay" : "shareLinkDays")}
                </option>
              )}
            </For>
          </select>
        </label>
        <p>{t("shareLinkWho")}</p>
        <p>{t("shareLinkRevocable")}</p>
        <Show when={props.alerte}>
          <p role="alert">{props.alerte}</p>
        </Show>
        <button type="submit" disabled={props.occupe}>
          {t("shareLinkConfirm")}
        </button>
      </form>
    </Dialogue>
  );
}

/**
 * « Insérer un lien de partage » : on choisit un fichier de « Mes fichiers » et
 * l’échéance du lien, qui s’insère dans le corps au curseur. L’annonce dit qui pourra
 * l’ouvrir et jusqu’à quand.
 */
export function InsererLien(props: {
  inserer: () => Inserer | undefined;
  acces?: AccesLiens;
}) {
  const acces = props.acces ?? accesLiens;
  const [etape, aller] = createSignal<"repos" | "fichier" | "echeance">(
    "repos",
  );
  const [fichier, retenir] = createSignal<EntreeFichier>();
  const [annonce, annoncer] = createSignal("");
  const [alerte, alerter] = createSignal("");
  const [occupe, occuper] = createSignal(false);
  async function inserer(source: EntreeFichier, duree: Duree) {
    occuper(true);
    alerter("");
    try {
      const lien = await acces.creer(source.id, duree);
      const url = new URL(lien.chemin, window.location.origin).href;
      props.inserer()?.(insertionDuLien(source.nom, url, lien.expire_a), false);
      annoncer(
        `${t("shareLinkInserted")} ${source.nom}. ${t("shareLinkScope")} ${date(lien.expire_a)}.`,
      );
      aller("repos");
    } catch {
      alerter(t("shareLinkFailed"));
    } finally {
      occuper(false);
    }
  }
  return (
    <div class={styles.lien}>
      {/* Sans corps prêt à le recevoir, un lien créé ne s’insérerait nulle part. */}
      <ALaPlace place="options">
        <button
          type="button"
          disabled={!props.inserer()}
          onClick={() => {
            annoncer("");
            alerter("");
            aller("fichier");
          }}
        >
          {t("shareLinkInsert")}
        </button>
      </ALaPlace>
      <p role="status" class={styles.annonce}>
        {annonce()}
      </p>
      <Show when={etape() === "fichier"}>
        <ChoixMesFichiers
          titre={t("shareLinkInsert")}
          fermer={() => aller("repos")}
          choisir={(choisi) => {
            retenir(choisi);
            aller("echeance");
          }}
        />
      </Show>
      <Show when={etape() === "echeance" && fichier()}>
        {(choisi) => (
          <DialogueEcheance
            fichier={choisi()}
            occupe={occupe()}
            alerte={alerte()}
            valider={(duree) => void inserer(choisi(), duree)}
            fermer={() => aller("repos")}
          />
        )}
      </Show>
    </div>
  );
}

/** Les liens encore valables d’un fichier de « Mes fichiers », chacun révocable. */
export function LiensDuFichier(props: {
  fichier: EntreeFichier;
  fermer: () => void;
  acces?: AccesLiens;
}) {
  const acces = props.acces ?? accesLiens;
  const [liste, garder] = createSignal<Lien[]>();
  const [alerte, alerter] = createSignal("");
  const [annonce, annoncer] = createSignal("");
  async function charger() {
    try {
      garder(await acces.lister(props.fichier.id));
    } catch {
      alerter(t("shareLinksUnavailable"));
    }
  }
  onSettled(() => {
    void charger();
  });
  async function revoquer(lien: Lien) {
    alerter("");
    annoncer("");
    try {
      await acces.revoquer(props.fichier.id, lien.id);
      annoncer(t("shareLinkRevoked"));
      await charger();
    } catch {
      alerter(t("shareLinkRevokeFailed"));
    }
  }
  return (
    <Dialogue
      titre={`${t("shareLinksOf")} ${props.fichier.nom}`}
      renoncer={props.fermer}
      fermeture={t("closeDialog")}
    >
      <p role="status" class={styles.annonce}>
        {annonce()}
      </p>
      <Show when={alerte()}>
        <p role="alert">{alerte()}</p>
      </Show>
      <Show when={liste()}>
        {(actifs) => (
          <Show when={actifs().length} fallback={<p>{t("shareLinksNone")}</p>}>
            <ul class={styles.liens} aria-label={t("shareLinksActive")}>
              <For each={actifs()} keyed={(lien) => lien.id}>
                {(lien) => (
                  <li>
                    <span>
                      {t("shareLinkCreated")} {date(lien().cree_a)},{" "}
                      {t("shareLinkUntil")} {date(lien().expire_a)}
                    </span>
                    <button type="button" onClick={() => void revoquer(lien())}>
                      {t("shareLinkRevoke")}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </Dialogue>
  );
}
