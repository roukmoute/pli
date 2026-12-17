import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import { formateur } from "../i18n/dates";
import { Icone } from "../icons/Icone";
import {
  acceptee,
  type Echec,
  type Envoi,
  type OptionsEnvoi,
  type Recu,
  type ReponseRelais,
} from "../sync/envoi";
import {
  formaterDans,
  fuseauLocal,
  fuseaux,
  instantDe,
  muraleDe,
} from "../sync/fuseaux";
import { Dialogue } from "./Archives";
import styles from "./redaction.module.css";
import { ecouterEnvoi } from "./suivi";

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

const heures = formateur({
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
            {heures().format(essai() * 1000)}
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

/** Un an, la plus lointaine échéance qu’accepte le serveur, moins une marge. */
const ECHEANCE_MAX = 366 * 86_400 - 60;

/**
 * Date, heure et fuseau d’un envoi programmé. L’heure se saisit telle qu’elle se lit
 * dans le fuseau choisi, par défaut celui du navigateur, une heure plus tard. Les champs
 * sont lus à la confirmation.
 */
function DialogueProgrammation(props: {
  programmer: (options: OptionsEnvoi) => void;
  renoncer: () => void;
}) {
  const local = fuseauLocal();
  const depart = muraleDe(Math.floor(Date.now() / 1000) + 3600, local);
  const [invalide, signaler] = createSignal(false);
  // Une liste nommée par son seul libellé, sans l’option choisie.
  const liste = createUniqueId();
  function programmer(formulaire: HTMLFormElement) {
    const champs = new FormData(formulaire);
    const champ = (nom: string) => String(champs.get(nom));
    const fuseau = champ("fuseau");
    const echeance = instantDe(champ("date"), champ("heure"), fuseau);
    const ecart = echeance - Date.now() / 1000;
    if (!(ecart > 0 && ecart <= ECHEANCE_MAX)) return signaler(true);
    props.programmer({ echeance, fuseau });
  }
  return (
    <Dialogue titre={t("scheduleTitle")} renoncer={props.renoncer}>
      <form
        class={styles.programmation}
        onInput={() => signaler(false)}
        onChange={() => signaler(false)}
        onSubmit={(e) => {
          e.preventDefault();
          programmer(e.currentTarget);
        }}
      >
        <label>
          {t("scheduleDate")}
          <input name="date" type="date" required value={depart.date} />
        </label>
        <label>
          {t("scheduleTime")}
          <input name="heure" type="time" required value={depart.heure} />
        </label>
        <div>
          <label for={liste}>{t("scheduleTimeZone")}</label>
          <select id={liste} name="fuseau">
            <For each={fuseaux()}>
              {(nom) => (
                <option value={nom} selected={nom === local}>
                  {nom}
                </option>
              )}
            </For>
          </select>
        </div>
        <Show when={invalide()}>
          <p role="alert">{t("scheduleInvalid")}</p>
        </Show>
        <Bouton type="submit">{t("scheduleConfirm")}</Bouton>
      </form>
    </Dialogue>
  );
}

/**
 * Ces messages ne s’ouvrent qu’après la commande Envoyer. Une autre commande d’envoi
 * prend son libellé et la remplace, confirmation d’un objet vide comprise. Programmable,
 * la commande propose aussi une échéance, que garde la confirmation d’un objet vide.
 */
export function CommandeEnvoi(props: {
  envoi: Envoi;
  libelle?: CleLibelle;
  envoyer?: (options: OptionsEnvoi) => unknown;
  programmable?: boolean;
  /** Ctrl ou Cmd + Entrée vaut alors un clic sur Envoyer, scellement compris. */
  raccourci?: boolean;
}) {
  let derniers: OptionsEnvoi = {};
  const envoyer = (options: OptionsEnvoi) => {
    derniers = options;
    void (props.envoyer ?? props.envoi.envoyer)(options);
  };
  createEffect(
    () => Boolean(props.raccourci),
    (actif) => {
      if (actif) return ecouterEnvoi(() => envoyer({}));
    },
  );
  const libelle = () => t(props.libelle ?? "send");
  const [programmation, ouvrirProgrammation] = createSignal(false);
  // Comme chez HEY, la flèche d’« Envoyer » propose d’envoyer plus tard ; le menu se
  // replie par Échap, quand le focus le quitte ou dès qu’une commande part.
  const [menu, deplier] = createSignal(false);
  const [remontee, ouvrirRemontee] = createSignal(false);
  let fleche!: HTMLButtonElement;
  function replier(e: KeyboardEvent) {
    if (e.key !== "Escape" || !menu()) return;
    e.preventDefault();
    deplier(false);
    fleche.focus();
  }
  return (
    <>
      <Show
        when={props.programmable}
        fallback={<Bouton onClick={() => envoyer({})}>{libelle()}</Bouton>}
      >
        <span
          class={styles.commandeEnvoi}
          onFocusOut={(e) => {
            const vers = e.relatedTarget as Node | null;
            if (vers && !e.currentTarget.contains(vers)) deplier(false);
          }}
        >
          <Bouton onClick={() => envoyer({})}>{libelle()}</Bouton>
          <button
            ref={fleche}
            type="button"
            class={styles.flecheEnvoi}
            aria-label={t("sendOptions")}
            aria-expanded={menu() ? "true" : "false"}
            onClick={() => deplier(!menu())}
            onKeyDown={replier}
          >
            <Icone nom="chevron" libelle={t("sendOptions")} />
          </button>
          <Show when={menu()}>
            <fieldset
              class={styles.menuEnvoi}
              aria-label={t("sendOptions")}
              onKeyDown={replier}
            >
              <p aria-hidden="true">{t("sendMenuTitle")}</p>
              <button
                type="button"
                onClick={() => {
                  deplier(false);
                  ouvrirProgrammation(true);
                }}
              >
                <span aria-hidden="true">
                  <Icone nom="plusTard" libelle={t("sendLater")} />
                </span>
                {t("sendLater")}
              </button>
              <button
                type="button"
                onClick={() => {
                  deplier(false);
                  ouvrirRemontee(true);
                }}
              >
                <span aria-hidden="true">
                  <Icone nom="remonter" libelle={t("sendBubbleUp")} />
                </span>
                {t("sendBubbleUp")}
              </button>
            </fieldset>
          </Show>
        </span>
        <Show when={remontee()}>
          <DialogueRemontee
            remonter={(date) => {
              ouvrirRemontee(false);
              envoyer({ remonter: date });
            }}
            renoncer={() => ouvrirRemontee(false)}
          />
        </Show>
        <Show when={programmation()}>
          <DialogueProgrammation
            programmer={(options) => {
              ouvrirProgrammation(false);
              envoyer(options);
            }}
            renoncer={() => ouvrirProgrammation(false)}
          />
        </Show>
      </Show>
      <Show when={props.envoi.etat() === "annule"}>
        <p role="status">{t("sendCancelled")}</p>
      </Show>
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
                onClick={() => envoyer({ ...derniers, sansObjet: true })}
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

/** Demain, en date locale `aaaa-mm-jj`. */
function demain() {
  const ici = new Date();
  const jour = new Date(ici.getFullYear(), ici.getMonth(), ici.getDate() + 1);
  const deux = (n: number) => String(n).padStart(2, "0");
  return `${jour.getFullYear()}-${deux(jour.getMonth() + 1)}-${deux(jour.getDate())}`;
}

/**
 * Comme chez HEY, « Maintenant, et faire remonter sans réponse… » : un calendrier, demain
 * par défaut, puis l’envoi. Le fil remonte ce jour-là à 9 h, à l’heure de l’appareil.
 */
export function DialogueRemontee(props: {
  remonter: (date: number) => void;
  renoncer: () => void;
}) {
  const jour = demain();
  return (
    <Dialogue titre={t("bubbleUpTitle")} renoncer={props.renoncer}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const [an, mois, quantieme] = String(
            new FormData(e.currentTarget).get("jour"),
          )
            .split("-")
            .map(Number);
          props.remonter(new Date(an, mois - 1, quantieme, 9).getTime() / 1000);
        }}
      >
        <p>{t("bubbleUpIntro")}</p>
        <label>
          {t("bubbleUpDate")}
          <input type="date" name="jour" required min={jour} value={jour} />
        </label>
        <button type="submit">{t("bubbleUpConfirm")}</button>
      </form>
    </Dialogue>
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

/** Secondes avant la fin du délai d’annulation, sans annonce à chaque seconde. */
export function CompteARebours(props: { echeance: number }) {
  const [maintenant, avancer] = createSignal(Date.now());
  onSettled(() => {
    const minuterie = window.setInterval(() => avancer(Date.now()), 1000);
    return () => window.clearInterval(minuterie);
  });
  const reste = () =>
    Math.max(0, Math.ceil(props.echeance - maintenant() / 1000));
  return (
    <p role="timer">
      {t("sendCountdown")} {reste()} {t("secondsShort")}
    </p>
  );
}

/** Échéance d’un envoi programmé, lue dans le fuseau où elle a été choisie. */
export function Echeance(props: { echeance: number; fuseau: string }) {
  return (
    <time datetime={new Date(props.echeance * 1000).toISOString()}>
      {formaterDans(props.echeance, props.fuseau)} ({props.fuseau})
    </time>
  );
}

/** Un envoi qui attend son échéance, ou son prochain essai, peut encore être annulé. */
function EnAttente(props: { envoi: Envoi }) {
  const recu = () => props.envoi.recu();
  const annulable = () =>
    props.envoi.etat() === "en_attente" &&
    Boolean(recu()?.echeance || recu()?.prochain_essai);
  const programme = () => {
    const r = recu();
    return r?.echeance && r.fuseau
      ? { echeance: r.echeance, fuseau: r.fuseau }
      : undefined;
  };
  return (
    <>
      <Switch fallback={<p role="status">{t("sendQueued")}</p>}>
        <Match when={programme()}>
          {(p) => (
            <p role="status">
              {t("sendScheduledFor")}{" "}
              <Echeance echeance={p().echeance} fuseau={p().fuseau} />
            </p>
          )}
        </Match>
        <Match when={recu()?.echeance}>
          {(echeance) => <CompteARebours echeance={echeance()} />}
        </Match>
      </Switch>
      <ProchainEssai recu={recu()} />
      <Show when={annulable()}>
        <Bouton onClick={() => void props.envoi.annuler()}>
          {t("cancelSend")}
        </Bouton>
        <Show when={props.envoi.refusAnnulation()}>
          {(message) => <p role="alert">{message()}</p>}
        </Show>
      </Show>
    </>
  );
}

export function EtatEnvoi(props: { envoi: Envoi }) {
  const reponses = () => props.envoi.recu()?.destinataires;
  return (
    <Switch fallback={<EnAttente envoi={props.envoi} />}>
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
