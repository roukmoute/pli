import { createMemo, For, Show, useContext } from "solid-js";
import { IndiceTouche, raccourciDe } from "../../clavier/barre-selection";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import { grouper } from "../../sync/actions-unifiees";
import {
  type Cible,
  type Suivi,
  type Workflow,
  Workflows,
} from "../../sync/workflows";
import { Symbole } from "../MenuMessage";
import { ChangerEtape, Indisponible, Panneau, Saisie } from "./Commandes";
import styles from "./workflows.module.css";

export function Pastilles(props: { fil: string; reunie: boolean }) {
  const suivi = useContext(Workflows);
  return (
    <For
      each={suivi
        ?.index()
        .get(props.reunie ? props.fil : `${suivi.compte}:${props.fil}`)}
    >
      {(lien) => <span class={styles.pastille}>{lien.workflow.nom}</span>}
    </For>
  );
}

export function SuiviFil(props: { fil: string }) {
  const suivi = useContext(Workflows);
  if (!suivi) return null;
  const liens = () => suivi.index().get(`${suivi.compte}:${props.fil}`);
  return (
    <Show when={liens()?.length}>
      <div class={styles.liens}>
        <For each={liens()} keyed={(l) => l.workflow.id}>
          {(lien) => (
            <div class={styles.lien}>
              <a href={`/workflows/${lien().workflow.id}`}>
                <Symbole nom="workflow" libelle={t("workflow")} />
                <span>{lien().workflow.nom}</span>
              </a>
              <ChangerEtape
                suivi={suivi}
                compte={suivi.compte}
                workflow={lien().workflow}
                etape={lien().etape}
                fil={props.fil}
                titre={lien().workflow.nom}
              />
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

export function AjouterAuWorkflow(props: {
  fils: () => string[];
  reunie?: boolean;
  terminer?: () => void;
  classe?: string;
}) {
  const suivi = useContext(Workflows);
  if (!suivi) return null;
  const cible = createMemo(() => {
    const ids = props.fils();
    if (!props.reunie) return { compte: suivi.compte, fils: ids };
    const groupes = grouper(ids);
    if (groupes.size !== 1) return;
    const [[compte, fils]] = groupes;
    return { compte, fils };
  });
  const libelle = () => t(props.terminer ? "workflow" : "workflowAdd");
  const proposer = () => {
    const lot = cible();
    if (lot) suivi.choisir({ ...lot, terminer: props.terminer });
  };
  return (
    <button
      type="button"
      class={props.classe}
      disabled={!cible()}
      {...(props.terminer ? raccourciDe("workflowSelection") : {})}
      aria-label={libelle()}
      title={cible() ? undefined : t("workflowMixed")}
      onClick={proposer}
    >
      <Symbole nom="workflow" libelle={t("workflow")} />
      {libelle()}
      <Show when={props.terminer}>
        <IndiceTouche nom="workflowSelection" />
      </Show>
    </button>
  );
}

function Choisir(props: { suivi: Suivi; cible: Cible }) {
  const suivi = props.suivi;
  const compte = props.cible.compte;
  const fils = props.cible.fils;
  const boite = () => suivi.liste().find((b) => b.boite.id === compte);
  const fermer = () => suivi.choisir(undefined);
  const present = (w: Workflow) =>
    fils.every((id) => w.etapes.some((e) => e.fils.includes(id)));
  async function ajouter(choix: string | Workflow) {
    // Lors d'un ajout groupé, ne pas ramener en première étape les fils déjà classés.
    const reponse = await suivi.agir(
      compte,
      typeof choix === "string"
        ? { action: "creer", nom: choix, fils }
        : {
            action: "classer",
            etape: choix.etapes[0].id,
            fils: fils.filter(
              (id) => !choix.etapes.some((e) => e.fils.includes(id)),
            ),
          },
      "workflowAssigned",
    );
    if (reponse) {
      fermer();
      props.cible.terminer?.();
    }
  }
  return (
    <Panneau titre={t("workflow")} fermer={fermer}>
      <Show
        when={boite()}
        fallback={<p role="alert">{t("mailboxUnavailable")}</p>}
      >
        {(active) => (
          <>
            <p>{active().boite.adresse}</p>
            <Show
              when={active().catalogue}
              fallback={<p role="status">{t("workflowLoading")}</p>}
            >
              {(catalogue) => (
                <Show
                  when={!catalogue().erreur}
                  fallback={
                    <Indisponible relire={() => void suivi.relire(compte)} />
                  }
                >
                  <For each={catalogue().liste} keyed={(w) => w.id}>
                    {(w) => (
                      <button
                        type="button"
                        disabled={suivi.occupe() || present(w())}
                        onClick={() => void ajouter(w())}
                      >
                        <Icone
                          nom={present(w()) ? "coche" : "workflow"}
                          libelle={t("workflow")}
                        />
                        {w().nom}
                      </button>
                    )}
                  </For>
                  <Saisie
                    initial=""
                    libelle={t("workflowName")}
                    occupe={suivi.occupe()}
                    valider={(nom) => void ajouter(nom)}
                  />
                  <small>{t("workflowPick")}</small>
                  <Show when={suivi.echec()}>
                    <p role="alert">{t("workflowError")}</p>
                  </Show>
                </Show>
              )}
            </Show>
          </>
        )}
      </Show>
    </Panneau>
  );
}

export function ChoixWorkflow(props: { suivi: Suivi }) {
  return (
    <Show when={props.suivi.selection()}>
      {(cible) => <Choisir suivi={props.suivi} cible={cible()} />}
    </Show>
  );
}
