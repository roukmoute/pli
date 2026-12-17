import { useNavigate } from "@solidjs/router";
import { createSignal, For, onSettled, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { DestinationTri } from "../sync";
import { lectureUnique } from "../sync/au-retour";
import { type AccesFormation, formation } from "../sync/formation";
import layout from "./courrier.module.css";

/** Lettre d’exemple de la formation, et la liste où elle va. */
interface Exemple {
  de: CleLibelle;
  objet: CleLibelle;
  extrait: CleLibelle;
  liste: DestinationTri;
}

// Trois lettres fictives, comme les exemples d’une formation : rien de la boîte n’est classé.
const EXEMPLES: readonly Exemple[] = [
  {
    de: "trainingPersonFrom",
    objet: "trainingPersonSubject",
    extrait: "trainingPersonSnippet",
    liste: "reception",
  },
  {
    de: "trainingNewsFrom",
    objet: "trainingNewsSubject",
    extrait: "trainingNewsSnippet",
    liste: "flux",
  },
  {
    de: "trainingReceiptFrom",
    objet: "trainingReceiptSubject",
    extrait: "trainingReceiptSnippet",
    liste: "justificatifs",
  },
];

// Les trois réponses de HEY, et ce qu’en dit chaque liste.
const REPONSES: readonly (readonly [DestinationTri, CleLibelle, CleLibelle])[] =
  [
    ["reception", "trainingAnswerPerson", "trainingGoesInbox"],
    ["flux", "trainingAnswerNews", "trainingGoesFeed"],
    ["justificatifs", "trainingAnswerReceipt", "trainingGoesPaperTrail"],
  ];

// Chaque destination a sa réponse : l’explication se lit dans cette table.
const EXPLICATIONS = Object.fromEntries(
  REPONSES.map(([destination, , explication]) => [destination, explication]),
) as Record<DestinationTri, CleLibelle>;
const explication = (liste: DestinationTri) => t(EXPLICATIONS[liste]);

/**
 * Formation au tri, comme celle de HEY : « Comment décririez-vous la lettre ci-dessous ? »,
 * pour trois lettres d’exemple, puis la manière automatique et la manière manuelle de
 * classer. Terminée, ou arrêtée plus tôt, elle ne se propose plus à cette boîte.
 */
export default function Formation(props: { invitation: Invitation }) {
  const naviguer = useNavigate();
  const [rang, avancer] = createSignal(0);
  const [reponse, repondre] = createSignal<DestinationTri>();
  async function finir() {
    await props.invitation.terminer();
    naviguer("/reception");
  }
  return (
    <main class={layout.defilement}>
      <div class={layout.pageCompte}>
        <Show
          when={EXEMPLES[rang()]}
          fallback={
            <section
              class={layout.carteFormation}
              aria-labelledby="formation-fin"
            >
              <h1 id="formation-fin" class={layout.titreFormation}>
                {t("trainingDoneTitle")}
              </h1>
              <p class={layout.texteFormation}>{t("trainingDoneIntro")}</p>
              <h2 class={layout.sousTitreFormation}>
                {t("trainingAutomaticTitle")}
              </h2>
              <p class={layout.texteFormation}>{t("trainingAutomatic")}</p>
              <h2 class={layout.sousTitreFormation}>
                {t("trainingManualTitle")}
              </h2>
              <p class={layout.texteFormation}>{t("trainingManual")}</p>
              <button
                type="button"
                class={layout.boutonFormation}
                onClick={() => void finir()}
              >
                {t("trainingThanks")}
              </button>
            </section>
          }
        >
          {(exemple) => (
            <section
              class={layout.carteFormation}
              aria-labelledby="formation-titre"
            >
              <h1 id="formation-titre" class={layout.titreFormation}>
                {t("trainingQuestion")}
              </h1>
              <div class={layout.choixFormation}>
                <For each={REPONSES}>
                  {([destination, libelle]) => (
                    <button
                      type="button"
                      class={layout.reponseFormation}
                      aria-pressed={
                        reponse() === destination ? "true" : "false"
                      }
                      disabled={reponse() !== undefined}
                      onClick={() => repondre(destination)}
                    >
                      {t(libelle)}
                    </button>
                  )}
                </For>
              </div>
              <Show when={reponse()}>
                {(choisie) => (
                  <p role="status">
                    {t(
                      choisie() === exemple().liste
                        ? "trainingRight"
                        : "trainingNotQuite",
                    )}{" "}
                    {explication(exemple().liste)}
                  </p>
                )}
              </Show>
              <Show when={reponse()}>
                <button
                  type="button"
                  class={layout.boutonFormation}
                  onClick={() => {
                    repondre(undefined);
                    avancer(rang() + 1);
                  }}
                >
                  {t("trainingNext")}
                </button>
              </Show>
              <button
                type="button"
                class={layout.finFormation}
                onClick={() => void finir()}
              >
                {t("trainingEnd")}
              </button>
              <article class={layout.exempleFormation}>
                <p>
                  <strong>{t(exemple().de)}</strong>
                </p>
                <h2>{t(exemple().objet)}</h2>
                <p>{t(exemple().extrait)}</p>
              </article>
            </section>
          )}
        </Show>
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
  async function charger() {
    try {
      proposer(!(await acces.lire()).terminee);
    } catch {
      // La Réception se passe de cette invitation.
    }
  }
  return {
    proposee,
    ...lectureUnique(charger),
    async terminer() {
      proposer(false);
      await acces.terminer().catch(() => {});
    },
  };
}
export type Invitation = ReturnType<typeof creerInvitationFormation>;

/**
 * « De Pli · Apprenez à trier votre courrier », en tête de la Réception tant que la
 * formation n’est pas terminée.
 */
export function InvitationFormation(props: { invitation: Invitation }) {
  onSettled(() => props.invitation.assurer());
  return (
    <Show when={props.invitation.proposee()}>
      <a
        class={layout.lettreRecyclage}
        href="/formation"
        data-lettre="formation"
      >
        <span aria-hidden="true">
          <Icone nom="justificatifs" libelle={t("trainingRow")} />
        </span>
        <span>
          <strong>{t("recyclingLetterFrom")}</strong> · {t("trainingRow")}
        </span>
      </a>
    </Show>
  );
}
