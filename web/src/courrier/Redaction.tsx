import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { For, Loading, lazy, Match, onSettled, Show, Switch } from "solid-js";
import { Bouton } from "../components/Bouton";
import { t } from "../i18n";
import type { Courrier } from "../sync";
import type { Redaction } from "../sync/redaction";
import layout from "./courrier.module.css";
import { ChampDestinataires } from "./Destinataires";
import { creerFermeture } from "./Fermeture";
import styles from "./redaction.module.css";
import { cheminLettre, ecouterEnregistrement, libelleSuivi } from "./suivi";

// L’éditeur ne se charge qu’à la première rédaction.
const Editeur = lazy(() => import("./Editeur"));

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
      <Show when={redaction.liens().pieces.length}>
        <ul class={styles.reprises} aria-label={t("forwardedFiles")}>
          <For each={redaction.liens().pieces}>
            {(piece) => (
              <li>
                <strong>{piece.nom || t("attachment")}</strong>{" "}
                <span>
                  {piece.mime} · {piece.taille.toLocaleString("fr")} o
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class={styles.pied}>
        <Bouton onClick={() => props.enregistrer()}>{t("save")}</Bouton>
        <p role="status">{libelleSuivi(redaction.suivi())}</p>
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

  // Retour à la page d’où la rédaction a été ouverte. Après une arrivée directe,
  // une réponse rejoint son fil sur la lettre d’origine, un autre message la Réception.
  function retour() {
    if (lieu.state?.retour) return naviguer(-1);
    const { origine } = redaction.liens();
    naviguer(
      origine?.fil ? cheminLettre(origine.fil, origine.message) : "/reception",
      {
        replace: true,
      },
    );
  }
  const fermeture = creerFermeture(redaction, retour);
  async function enregistrer() {
    // L’adresse désigne le brouillon dès son premier enregistrement.
    if (await redaction.enregistrer())
      naviguer(`/ecrire/${redaction.id}`, {
        replace: true,
        state: lieu.state,
      });
  }
  onSettled(() => ecouterEnregistrement(() => void enregistrer()));

  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("compose")}</h1>
          <button
            type="button"
            class={styles.fermer}
            onClick={() => fermeture.fermer()}
          >
            {t("closeDialog")}
          </button>
        </header>
        <Switch
          fallback={
            <Formulaire
              redaction={redaction}
              enregistrer={() => void enregistrer()}
              supprimer={() => fermeture.supprimer()}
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
      </div>
      <fermeture.Questions />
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
