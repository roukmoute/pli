import { useLocation, useNavigate, useParams } from "@solidjs/router";
import {
  createSignal,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import type { Courrier } from "../sync";
import type { Redaction, Suivi } from "../sync/redaction";
import { Dialogue } from "./Archives";
import layout from "./courrier.module.css";
import { ChampDestinataires } from "./Destinataires";
import styles from "./redaction.module.css";

// L’éditeur ne se charge qu’à la première rédaction.
const Editeur = lazy(() => import("./Editeur"));

const SUIVIS: Record<Suivi, CleLibelle | undefined> = {
  neuf: undefined,
  modifie: "draftUnsaved",
  envoi: "draftSaving",
  en_attente: "syncing",
  depose: "draftSynced",
  sans_dossier: "draftNoFolder",
  refuse: "draftRefused",
  perime: "draftStale",
  erreur: "draftSaveError",
};

function Formulaire(props: {
  redaction: Redaction;
  enregistrer: () => void;
  supprimer: () => void;
}) {
  const redaction = props.redaction;
  let objet!: HTMLInputElement;
  // Les champs reprennent le brouillon une fois, puis suivent la saisie.
  onSettled(() => {
    objet.value = redaction.contenu().objet;
  });
  const suivi = () => {
    const libelle = SUIVIS[redaction.suivi()];
    return libelle ? t(libelle) : "";
  };
  return (
    <form class={styles.formulaire} onSubmit={(e) => e.preventDefault()}>
      <ChampDestinataires
        champ="to"
        premier
        destinataires={redaction.contenu().destinataires}
        changer={(destinataires) => redaction.modifier({ destinataires })}
      />
      <ChampDestinataires
        champ="cc"
        destinataires={redaction.contenu().destinataires}
        changer={(destinataires) => redaction.modifier({ destinataires })}
      />
      <ChampDestinataires
        champ="bcc"
        destinataires={redaction.contenu().destinataires}
        changer={(destinataires) => redaction.modifier({ destinataires })}
      />
      <input
        ref={objet}
        type="text"
        class={styles.objet}
        aria-label={t("subject")}
        placeholder={t("subject")}
        onInput={(e) => redaction.modifier({ objet: e.currentTarget.value })}
      />
      <Loading fallback={<p role="status">{t("editorLoading")}</p>}>
        <Editeur
          initial={redaction.contenu().html}
          changer={(html, texte) => redaction.modifier({ html, texte })}
        />
      </Loading>
      <div class={styles.pied}>
        <Bouton onClick={() => props.enregistrer()}>{t("save")}</Bouton>
        <p role="status">{suivi()}</p>
        <Show when={redaction.existe()}>
          <button
            type="button"
            class={styles.supprimer}
            onClick={() => props.supprimer()}
          >
            {t("deleteDraft")}
          </button>
        </Show>
      </div>
    </form>
  );
}

function Page(props: { redaction: Redaction }) {
  const redaction = props.redaction;
  const lieu = useLocation<{ retour?: string }>();
  const naviguer = useNavigate();
  const [question, demander] = createSignal<"fermeture" | "suppression">();
  const [echec, signaler] = createSignal(false);

  // Retour à la page d’où la rédaction a été ouverte. Absente après une arrivée directe.
  function retour() {
    if (lieu.state?.retour) naviguer(-1);
    else naviguer("/reception", { replace: true });
  }
  function quitter() {
    redaction.fermer();
    retour();
  }
  async function enregistrer() {
    // L’adresse désigne le brouillon dès son premier enregistrement.
    if (await redaction.enregistrer())
      naviguer(`/ecrire/${redaction.id}`, {
        replace: true,
        state: lieu.state,
      });
  }
  async function conserver() {
    demander(undefined);
    await redaction.enregistrer();
    if (!redaction.aSauver()) quitter();
  }
  async function supprimer() {
    demander(undefined);
    try {
      await redaction.supprimer();
    } catch {
      signaler(true);
      return;
    }
    retour();
  }
  onSettled(() => {
    const raccourci = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void enregistrer();
      }
    };
    window.addEventListener("keydown", raccourci);
    return () => window.removeEventListener("keydown", raccourci);
  });

  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("compose")}</h1>
          <button
            type="button"
            class={styles.fermer}
            onClick={() =>
              redaction.aSauver() ? demander("fermeture") : quitter()
            }
          >
            {t("closeDialog")}
          </button>
        </header>
        <Switch
          fallback={
            <Formulaire
              redaction={redaction}
              enregistrer={() => void enregistrer()}
              supprimer={() => demander("suppression")}
            />
          }
        >
          <Match when={redaction.etat() === "chargement"}>
            <p role="status">{t("draftLoading")}</p>
          </Match>
          <Match when={redaction.etat() === "introuvable"}>
            <p role="alert">{t("draftMissing")}</p>
          </Match>
          <Match when={redaction.etat() === "erreur"}>
            <p role="alert">
              {t("draftUnavailable")}{" "}
              <button type="button" onClick={() => redaction.recharger()}>
                {t("retry")}
              </button>
            </p>
          </Match>
        </Switch>
        <Show when={echec()}>
          <p role="alert">{t("deleteDraftError")}</p>
        </Show>
      </div>
      <Show when={question() === "fermeture"}>
        <Dialogue
          titre={t("keepDraftTitle")}
          renoncer={() => demander(undefined)}
          fermeture={t("continueWriting")}
        >
          <ul>
            <li>
              <button type="button" onClick={() => void conserver()}>
                {t("keepDraft")}
              </button>
            </li>
            <li>
              <button type="button" onClick={quitter}>
                {t("discardChanges")}
              </button>
            </li>
          </ul>
        </Dialogue>
      </Show>
      <Show when={question() === "suppression"}>
        <Dialogue
          titre={t("deleteDraftTitle")}
          renoncer={() => demander(undefined)}
          prudent
        >
          <p>{t("deleteDraftHelp")}</p>
          <ul>
            <li>
              <button type="button" onClick={() => void supprimer()}>
                {t("delete")}
              </button>
            </li>
          </ul>
        </Dialogue>
      </Show>
    </main>
  );
}

/** Page « Écrire » : un nouveau message, ou le brouillon que désigne l’adresse. */
export default function EcranRedaction(props: { courrier: Courrier }) {
  const params = useParams<{ id?: string }>();
  return (
    <Show when={props.courrier.redactions.ouvrir(params.id)} keyed>
      {(redaction) => <Page redaction={redaction} />}
    </Show>
  );
}
