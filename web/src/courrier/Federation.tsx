import { createSignal, onSettled, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import {
  ADRESSE_RATTACHEMENT,
  type AnnonceFederation,
  detacherIdentite,
  type IssueFederation,
  lireFederation,
  prendreIssue,
} from "../sync/federation";
import styles from "./kdrive.module.css";

/** Ce que les réglages disent d’un retour du fournisseur après un rattachement. */
const ISSUES: Partial<Record<IssueFederation, CleLibelle>> = {
  rattachee: "federationLinkedNow",
  deja_liee: "federationAlreadyLinked",
  refusee: "federationLinkFailed",
  annulee: "federationLinkFailed",
  indisponible: "federationLinkFailed",
};

/** Le fournisseur d’identité vu des réglages, remplaçable dans les tests. */
export interface AccesReglagesFederation {
  lire: () => Promise<AnnonceFederation>;
  detacher: () => Promise<void>;
}

const acces: AccesReglagesFederation = {
  lire: lireFederation,
  detacher: detacherIdentite,
};

/**
 * Rattacher ou détacher l’identité fédérée du profil. La section n’existe que pour une
 * session de gestion, quand l’administration a réglé un fournisseur.
 */
export function ReglagesFederation(props: { acces?: AccesReglagesFederation }) {
  const federation = props.acces ?? acces;
  const issue = prendreIssue();
  const message = issue && ISSUES[issue];
  const [annonce, garder] = createSignal<AnnonceFederation>({});
  const [echec, echouer] = createSignal(false);
  const [occupe, occuper] = createSignal(false);
  function relire() {
    federation
      .lire()
      .then(garder)
      .catch(() => garder({}));
  }
  onSettled(relire);
  async function detacher() {
    occuper(true);
    echouer(false);
    try {
      await federation.detacher();
      relire();
    } catch {
      echouer(true);
    } finally {
      occuper(false);
    }
  }
  const fournisseur = () => {
    const f = annonce().fournisseur;
    return f?.rattachee === undefined ? undefined : f;
  };
  return (
    <Show when={fournisseur()} keyed>
      {(f) => (
        <section class={styles.reglages} aria-labelledby="titre-federation">
          <h2 id="titre-federation">{t("federationTitle")}</h2>
          <p>{t("federationIntro")}</p>
          <Show when={message} keyed>
            {(cle) => (
              <p role={issue === "rattachee" ? "status" : "alert"}>{t(cle)}</p>
            )}
          </Show>
          <div class={styles.liaison}>
            <Show
              when={f.rattachee}
              fallback={
                // Le routeur de l’application garderait le lien pour lui : la page du
                // service doit se charger pour partir chez le fournisseur.
                <a href={ADRESSE_RATTACHEMENT} rel="external">
                  {t("federationLink")} ({f.libelle})
                </a>
              }
            >
              <p>
                {t("federationLinked")} ({f.libelle})
              </p>
              <button
                type="button"
                disabled={occupe()}
                onClick={() => void detacher()}
              >
                {t("federationUnlink")}
              </button>
            </Show>
          </div>
          <Show when={echec()}>
            <p role="alert">{t("federationUnlinkFailed")}</p>
          </Show>
        </section>
      )}
    </Show>
  );
}
