import { For, Match, onSettled, Show, Switch } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier } from "../sync";
import type { ResumeBrouillon } from "../sync/brouillons-api";
import layout from "./courrier.module.css";
import { dates } from "./Ligne";
import styles from "./redaction.module.css";

// Les liens vers la rédaction disent où revenir à sa fermeture.
const RETOUR = JSON.stringify({ retour: "/brouillons" });

function pour(brouillon: ResumeBrouillon) {
  const { to, cc, bcc } = brouillon.destinataires;
  return (
    [...to, ...cc, ...bcc]
      .map((contact) => contact.name || contact.address)
      .join(", ") || t("noRecipient")
  );
}

/** Brouillons enregistrés du compte. Ouvrir une ligne reprend sa rédaction. */
export default function EcranBrouillons(props: { courrier: Courrier }) {
  const liste = props.courrier.redactions.liste;
  onSettled(() => {
    void liste.recharger();
    void props.courrier.dossiers.charger();
  });
  const brouillons = () => {
    const etat = liste.etat();
    return etat.statut === "pret" ? etat.valeur : undefined;
  };
  // Les brouillons écrits ailleurs restent lisibles dans le dossier de la messagerie.
  const dossier = () => {
    const etat = props.courrier.dossiers.etat();
    return etat.statut === "pret"
      ? etat.valeur.find((d) => d.role === "drafts")
      : undefined;
  };
  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("drafts")}</h1>
          <a
            href="/ecrire"
            class={layout.ecrire}
            aria-label={t("compose")}
            state={RETOUR}
          >
            <Icone nom="ecrire" libelle={t("compose")} />
            {t("compose")}
          </a>
        </header>
        <Switch fallback={<p role="status">{t("draftsLoading")}</p>}>
          <Match when={brouillons()}>
            {(lignes) => (
              <Show
                when={lignes().length}
                fallback={<p class={layout.vide}>{t("noDrafts")}</p>}
              >
                <ul class={styles.brouillons} aria-label={t("drafts")}>
                  <For each={lignes()} keyed={(brouillon) => brouillon.id}>
                    {(brouillon) => (
                      <li>
                        <a href={`/ecrire/${brouillon().id}`} state={RETOUR}>
                          <span class={styles.pour}>{pour(brouillon())}</span>
                          <Show when={brouillon().conflit_de}>
                            <span>{t("draftConflict")}</span>
                          </Show>
                          <strong>{brouillon().objet || t("noSubject")}</strong>
                          <span class={styles.extrait}>
                            {brouillon().extrait}
                          </span>
                          <time
                            datetime={new Date(
                              brouillon().modifie * 1000,
                            ).toISOString()}
                          >
                            {dates().format(brouillon().modifie * 1000)}
                          </time>
                        </a>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            )}
          </Match>
          <Match when={liste.etat().statut === "erreur"}>
            <p role="alert">
              {t("draftsError")}{" "}
              <button type="button" onClick={() => void liste.recharger()}>
                {t("retry")}
              </button>
            </p>
          </Match>
        </Switch>
        <Show when={dossier()}>
          {(annonce) => (
            <a class={styles.dossier} href={`/dossier/${annonce().id}`}>
              {t("draftsFolder")}
            </a>
          )}
        </Show>
      </div>
    </main>
  );
}
