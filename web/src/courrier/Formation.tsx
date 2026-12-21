import { useLocation, useNavigate } from "@solidjs/router";
import { createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { lectureUnique } from "../sync/au-retour";
import { type AccesFormation, formation } from "../sync/formation";
import layout from "./courrier.module.css";
import styles from "./formation.module.css";
import { Casier, Journal, Recu } from "./IllustrationsTri";

const EXPEDITEURS = "/nouveaux-expediteurs";

/** Le guide n’a pas accès au courrier. Les décisions restent sur l’écran de tri. */
export default function Formation(props: { invitation: Invitation }) {
  const naviguer = useNavigate();
  const lieu = useLocation<{ retour?: string }>();
  function terminer(destination: string) {
    // Réutiliser la page précédente préserve la boîte et le retour depuis le tri.
    void props.invitation.terminer();
    if (lieu.state?.retour === destination) naviguer(-1);
    else naviguer(destination, { replace: true });
  }
  return (
    <main
      class={`${layout.defilement} ${styles.page}`}
      aria-labelledby="titre-tri"
    >
      <div class={styles.guide}>
        <header>
          <h1 id="titre-tri">{t("trainingTitle")}</h1>
          <p>{t("trainingIntro")}</p>
        </header>
        <div class={styles.destinations}>
          <section class={styles.reception}>
            <Casier />
            <h2>{t("inbox")}</h2>
            <p>{t("trainingInbox")}</p>
          </section>
          <section class={styles.flux}>
            <Journal />
            <h2>{t("feed")}</h2>
            <p>{t("trainingFeed")}</p>
          </section>
          <section class={styles.justificatifs}>
            <Recu />
            <h2>{t("paperTrail")}</h2>
            <p>{t("trainingReceipts")}</p>
          </section>
        </div>
        <div class={styles.gestes}>
          <section>
            <span aria-hidden="true">
              <Icone nom="regles" libelle={t("trainingSender")} />
            </span>
            <div>
              <h2>{t("trainingSender")}</h2>
              <p>
                {t("trainingChoice")} <strong>{t("screenYes")}</strong>{" "}
                {t("trainingOther")}
              </p>
              <p>{t("trainingScope")}</p>
            </div>
          </section>
          <section>
            <span aria-hidden="true">
              <Icone nom="plus" libelle={t("trainingThread")} />
            </span>
            <div>
              <h2>{t("trainingThread")}</h2>
              <p>
                {t("trainingOpen")} <strong>{t("more")}</strong>{" "}
                {t("trainingMove")}
              </p>
            </div>
          </section>
        </div>
        <footer class={styles.actions}>
          <button
            type="button"
            class={styles.ouvrir}
            onClick={() => terminer(EXPEDITEURS)}
          >
            {t("trainingStart")}
            <span aria-hidden="true">
              <Icone nom="chevron" libelle={t("screener")} />
            </span>
          </button>
          <button
            type="button"
            class={styles.fin}
            onClick={() => terminer("/reception")}
          >
            {t("trainingDone")}
          </button>
        </footer>
      </div>
    </main>
  );
}

/**
 * Invitation à la formation, en tête de la Réception : lue au premier affichage, puis au
 * retour sur l’onglet. Elle s’efface dès la formation terminée, ou arrêtée plus tôt.
 */
export function creerInvitationFormation(acces: AccesFormation = formation) {
  const [proposee, proposer] = createSignal(false);
  let fermee = false;
  async function charger() {
    try {
      const etat = await acces.lire();
      // Une lecture lancée avant la fin du guide ne doit pas faire revenir le lien.
      if (!fermee) proposer(!etat.terminee);
    } catch {
      // La Réception se passe de cette invitation.
    }
  }
  return {
    proposee,
    ...lectureUnique(charger),
    async terminer() {
      fermee = true;
      proposer(false);
      await acces.terminer().catch(() => {});
    },
  };
}
export type Invitation = ReturnType<typeof creerInvitationFormation>;

/** L’aide se fait discrète après la première visite et reste accessible depuis le tri. */
export function InvitationFormation(props: { invitation: Invitation }) {
  onSettled(() => props.invitation.assurer());
  return (
    <Show when={props.invitation.proposee()}>
      <a
        class={layout.guideTri}
        href="/formation"
        state={JSON.stringify({ retour: "/reception" })}
      >
        <span aria-hidden="true">
          <Icone nom="aide" libelle={t("trainingRow")} />
        </span>
        {t("trainingRow")}
      </a>
    </Show>
  );
}
