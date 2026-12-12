import { For, Match, Show, Switch } from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import {
  acceptee,
  type Echec,
  type Envoi,
  type OptionsEnvoi,
  type Recu,
  type ReponseRelais,
} from "../sync/envoi";
import { Dialogue } from "./Archives";
import styles from "./redaction.module.css";

const REFUS: Record<Echec, CleLibelle> = {
  identification: "sendRefusedIdentification",
  destinataire: "sendRefusedRecipients",
  taille: "sendRefusedSize",
  temporaire: "sendRefusedTemporary",
  definitive: "sendRefused",
};

/** Motif d’un refus. Un reçu sans classe garde le message général. */
export function motifRefus(recu?: Recu) {
  return t(recu?.echec ? REFUS[recu.echec] : "sendRefused");
}

const heures = new Intl.DateTimeFormat("fr", {
  hour: "2-digit",
  minute: "2-digit",
});

/** Heure du prochain essai d’un envoi ajourné par le serveur. */
export function ProchainEssai(props: { recu?: Recu }) {
  return (
    <Show when={props.recu?.prochain_essai}>
      {(essai) => (
        <p role="status">
          {t("sendDeferred")}{" "}
          <time datetime={new Date(essai() * 1000).toISOString()}>
            {heures.format(essai() * 1000)}
          </time>
        </p>
      )}
    </Show>
  );
}

/** Réponse du serveur à chaque destinataire : un refusé est nommé avec son motif. */
export function ReponsesRelais(props: { reponses?: ReponseRelais[] }) {
  return (
    <Show when={props.reponses?.length}>
      <ul class={styles.reponsesRelais} aria-label={t("sendResponses")}>
        <For each={props.reponses}>
          {(reponse) => (
            <li>
              <span>{reponse.adresse}</span>
              <Show
                when={acceptee(reponse)}
                fallback={
                  <span class={styles.refuse}>
                    {t("recipientRefused")} ({reponse.code} {reponse.texte})
                  </span>
                }
              >
                <span class={styles.accepte}>{t("recipientAccepted")}</span>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

/**
 * Ces messages ne s’ouvrent qu’après la commande Envoyer. Une autre commande d’envoi
 * prend son libellé et la remplace, confirmation d’un objet vide comprise.
 */
export function CommandeEnvoi(props: {
  envoi: Envoi;
  libelle?: CleLibelle;
  envoyer?: (options: OptionsEnvoi) => unknown;
}) {
  const envoyer = (options: OptionsEnvoi) =>
    void (props.envoyer ?? props.envoi.envoyer)(options);
  return (
    <>
      <Bouton onClick={() => envoyer({})}>{t(props.libelle ?? "send")}</Bouton>
      <Show when={props.envoi.etat() === "erreur"}>
        <p role="alert">{props.envoi.erreur()}</p>
      </Show>
      <Show when={props.envoi.etat() === "refuse"}>
        <p role="alert">{motifRefus(props.envoi.recu())}</p>
        <ReponsesRelais reponses={props.envoi.recu()?.destinataires} />
      </Show>
      <Show when={props.envoi.etat() === "objet"}>
        <Dialogue
          titre={t("sendEmptySubject")}
          renoncer={props.envoi.renoncer}
          fermeture={t("continueWriting")}
        >
          <ul>
            <li>
              <button
                type="button"
                onClick={() => envoyer({ sansObjet: true })}
              >
                {t("sendWithoutSubject")}
              </button>
            </li>
          </ul>
        </Dialogue>
      </Show>
    </>
  );
}

/** Décisions sur un envoi à vérifier. */
export function DecisionsEnvoi(props: {
  confirmer: () => void;
  renvoyer: () => void;
}) {
  return (
    <div class={styles.decisions}>
      <Bouton onClick={() => props.confirmer()}>{t("sendConfirm")}</Bouton>
      <Bouton onClick={() => props.renvoyer()}>{t("sendAgain")}</Bouton>
    </div>
  );
}

export function EtatEnvoi(props: { envoi: Envoi }) {
  const reponses = () => props.envoi.recu()?.destinataires;
  return (
    <Switch
      fallback={
        <>
          <p role="status">{t("sendQueued")}</p>
          <ProchainEssai recu={props.envoi.recu()} />
        </>
      }
    >
      <Match
        when={
          props.envoi.etat() === "classe" || props.envoi.etat() === "accepte"
        }
      >
        <p role="status">{t("sendAccepted")}</p>
        <ReponsesRelais reponses={reponses()} />
      </Match>
      <Match when={props.envoi.etat() === "incertain"}>
        <p role="alert">{t("sendUncertain")}</p>
        <ReponsesRelais reponses={reponses()} />
        <DecisionsEnvoi
          confirmer={() => void props.envoi.confirmer()}
          renvoyer={() => void props.envoi.renvoyer()}
        />
      </Match>
      <Match when={props.envoi.etat() === "verification"}>
        <p role="status">{t("sendUnknown")}</p>
        <Bouton onClick={() => void props.envoi.verifier()}>
          {t("sendVerify")}
        </Bouton>
      </Match>
    </Switch>
  );
}
