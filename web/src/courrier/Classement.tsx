import { For, Match, Show, Switch } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier, DestinationTri } from "../sync";
import type { Classe } from "../sync/classement";
import styles from "./courrier.module.css";
import { Symbole } from "./MenuMessage";

/** Les trois listes où une lettre de la boîte de réception peut se lire. */
const LISTES: readonly DestinationTri[] = [
  "reception",
  "flux",
  "justificatifs",
];
const commandes: Record<DestinationTri, CleLibelle> = {
  reception: "fileToInbox",
  flux: "fileToFeed",
  justificatifs: "fileToPaperTrail",
};
const noms: Record<DestinationTri, CleLibelle> = {
  reception: "inbox",
  flux: "feed",
  justificatifs: "paperTrail",
};
const arrivees: Record<DestinationTri, CleLibelle> = {
  reception: "intoInbox",
  flux: "intoFeed",
  justificatifs: "intoPaperTrail",
};

/** Liste de classement que cette vue affiche. Un dossier ou les Favoris n’en sont pas une. */
export function listeDe(vue: string) {
  return LISTES.find((liste) => liste === vue);
}

/**
 * Classe des fils dans une autre liste, d’un geste. Le choix ne vaut que pour eux :
 * la décision prise pour leur expéditeur ne change pas.
 */
export function CommandesClassement(props: {
  tuiles?: boolean;
  courrier: Courrier;
  vue: DestinationTri;
  /** Fils visés au moment du geste. */
  cibles: () => string[];
  /** Expéditeur de chacun de ces fils, quand il est connu. */
  adresses: () => (string | null)[];
  /** Élément qui nomme ce que ces commandes classent. */
  decrit?: string;
  /** Après le lancement : replace le focus ou quitte le fil ouvert. */
  apres: () => void;
  class?: string;
}) {
  function classer(vers: DestinationTri) {
    void props.courrier.classement.classer(
      props.vue,
      props.cibles(),
      vers,
      props.adresses(),
    );
    props.apres();
  }
  return (
    <BoutonsClassement
      depuis={props.vue}
      tuiles={props.tuiles}
      classer={classer}
      decrit={props.decrit}
      class={props.class}
    />
  );
}

/** Un bouton par autre liste de classement que celle d’où l’on classe. */
export function BoutonsClassement(props: {
  tuiles?: boolean;
  depuis: DestinationTri;
  classer: (vers: DestinationTri) => void;
  decrit?: string;
  class?: string;
}) {
  return (
    <For each={LISTES.filter((liste) => liste !== props.depuis)}>
      {(vers) => (
        <button
          type="button"
          class={props.class}
          aria-label={t(commandes[vers])}
          aria-describedby={props.decrit}
          onClick={() => props.classer(vers)}
        >
          <Show when={props.tuiles} fallback={t(commandes[vers])}>
            <Symbole nom={vers} libelle={t(noms[vers])} />
            {t(noms[vers])}
          </Show>
        </button>
      )}
    </For>
  );
}

/**
 * Annonce le dernier classement. Quand un seul expéditeur est concerné et que sa
 * décision envoie ailleurs, propose à part d’y classer aussi ses prochains messages.
 */
export function AnnonceClassement(props: { courrier: Courrier }) {
  const classement = props.courrier.classement;
  const arrivee = (classe: Classe) => t(arrivees[classe.vers]);
  return (
    <Show when={classement.dernier()}>
      {(classe) => (
        <aside class={styles.annonce}>
          <p role="status">
            <Show when={classe().classes}>
              {classe().classes}{" "}
              {t(classe().classes === 1 ? "filedOne" : "filedMany")}{" "}
              {arrivee(classe())}.{" "}
            </Show>
            <Show when={classe().suite === "en_cours"}>
              {t("fileRuleSaving")}
            </Show>
            <Show when={classe().suite === "enregistree" && classe().regle}>
              {(regle) => (
                <>
                  {t("nextMessagesFrom")} {regle().adresse} {t("willGo")}{" "}
                  {arrivee(classe())}.
                </>
              )}
            </Show>
          </p>
          <Show when={classe().refuses}>
            <p role="alert">
              {classe().refuses}{" "}
              {t(classe().refuses === 1 ? "notFiledOne" : "notFiledMany")}
            </p>
          </Show>
          <Switch>
            <Match when={classe().suite === "conflit"}>
              <p role="alert">{t("fileRuleConflict")}</p>
            </Match>
            <Match when={classe().suite === "erreur"}>
              <p role="alert">{t("fileRuleError")}</p>
            </Match>
          </Switch>
          <Show when={!classe().suite && classe().regle}>
            {(regle) => (
              <button
                type="button"
                class={styles.boutonLot}
                onClick={() => void classement.etendre()}
              >
                {t("fileNextToo")} {regle().adresse}
              </button>
            )}
          </Show>
          <button
            type="button"
            class={styles.fermerBulle}
            aria-label={t("dismissNotice")}
            onClick={() => classement.fermer()}
          >
            <Icone nom="fermer" libelle={t("dismissNotice")} />
          </button>
        </aside>
      )}
    </Show>
  );
}
