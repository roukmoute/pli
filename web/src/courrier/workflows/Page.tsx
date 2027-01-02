import { useNavigate, useParams } from "@solidjs/router";
import { createMemo, createSignal, For, Show, useContext } from "solid-js";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import { type Suivi, type Workflow, Workflows } from "../../sync/workflows";
import { Confirmation } from "../Archives";
import clips from "../clips.module.css";
import { Indisponible, Panneau, Saisie, titreEtape } from "./Commandes";
import { Tableau } from "./Tableau";
import styles from "./workflows.module.css";

function Creation(props: { suivi: Suivi; ancre: DOMRect; fermer: () => void }) {
  const naviguer = useNavigate();
  const suivi = props.suivi;
  const [compte, choisir] = createSignal(
    suivi.liste().length === 1 ? suivi.compte : 0,
  );
  async function creer(nom: string) {
    const resultat = await suivi.agir(
      compte(),
      { action: "creer", nom },
      "workflowCreated",
    );
    const cree = resultat?.at(-1);
    if (cree) {
      props.fermer();
      naviguer(`/workflows/${cree.id}`);
    }
  }
  return (
    <Panneau
      titre={t("workflowCreate")}
      fermer={props.fermer}
      ancre={props.ancre}
    >
      <Saisie
        initial=""
        libelle={t("workflowName")}
        occupe={suivi.occupe()}
        valider={(nom) => void creer(nom)}
      >
        <Show when={suivi.liste().length > 1}>
          <label>
            {t("mailbox")}
            <select
              required
              value={compte() ? String(compte()) : ""}
              onChange={(e) => choisir(Number(e.currentTarget.value))}
            >
              <option value="">{t("workflowChoose")}</option>
              <For each={suivi.liste()} keyed={(b) => b.boite.id}>
                {(b) => (
                  <option value={String(b().boite.id)}>
                    {b().boite.adresse}
                  </option>
                )}
              </For>
            </select>
          </label>
        </Show>
      </Saisie>
      <Show when={suivi.echec()}>
        <p role="alert">{t("workflowError")}</p>
      </Show>
    </Panneau>
  );
}

function Tous(props: { suivi: Suivi }) {
  const suivi = props.suivi;
  const [ancre, ouvrir] = createSignal<DOMRect>();
  const groupes = createMemo(() =>
    suivi
      .liste()
      .flatMap(({ boite, catalogue }) =>
        catalogue?.liste.length ? [{ boite, workflows: catalogue.liste }] : [],
      ),
  );
  const [retrait, demander] = createSignal<{
    compte: number;
    workflow: Workflow;
  }>();
  return (
    <section class={styles.feuille}>
      <button
        class={styles.nouveau}
        aria-label={t("workflowCreate")}
        type="button"
        onClick={(e) => ouvrir(e.currentTarget.getBoundingClientRect())}
      >
        <Icone nom="ajouter" libelle={t("workflowCreate")} />
        {t("workflowNew")}
      </button>
      <h1>
        <Icone nom="workflow" libelle={t("workflow")} />
        {t("allWorkflows")}
      </h1>
      <Show
        when={suivi
          .liste()
          .every((b) => b.catalogue?.liste.length === 0 && !b.catalogue.erreur)}
      >
        <div class={clips.illustration}>
          <p>
            {t("workflowIntro")} <strong>{t("workflowProgress")}</strong>{" "}
            {t("workflowExample")} <strong>+ {t("workflowNew")}</strong>.
          </p>
        </div>
      </Show>
      <For each={groupes()} keyed={(b) => b.boite.id}>
        {(b) => (
          <>
            <h2 title={b().boite.adresse}>
              {b().boite.libelle || b().boite.adresse}
            </h2>
            <For each={b().workflows} keyed={(w) => w.id}>
              {(w) => (
                <div class={styles.ligne}>
                  <a href={`/workflows/${w().id}`}>
                    <Icone nom="workflow" libelle={t("workflow")} />
                    <span>
                      {w().nom}
                      <small>{w().etapes.map(titreEtape).join(" → ")}</small>
                    </span>
                  </a>
                  <button
                    type="button"
                    aria-label={`${t("workflowDelete")} · ${w().nom}`}
                    onClick={() =>
                      demander({ compte: b().boite.id, workflow: w() })
                    }
                  >
                    <Icone nom="corbeille" libelle={t("workflowDelete")} />
                  </button>
                </div>
              )}
            </For>
          </>
        )}
      </For>
      <Show when={ancre()}>
        {(position) => (
          <Creation
            suivi={suivi}
            ancre={position()}
            fermer={() => ouvrir(undefined)}
          />
        )}
      </Show>
      <Show when={retrait()}>
        {(cible) => (
          <Confirmation
            titre={t("workflowDelete")}
            portee={`${cible().workflow.nom} · ${t("workflowWarning")}`}
            confirmer={() => {
              void suivi.agir(
                cible().compte,
                { action: "supprimer", workflow: cible().workflow.id },
                "workflowDeleted",
              );
              demander(undefined);
            }}
            renoncer={() => demander(undefined)}
          />
        )}
      </Show>
    </section>
  );
}

export default function Page(props: {
  conserver: () => Promise<string | undefined>;
}) {
  const suivi = useContext(Workflows);
  if (!suivi) return null;
  const params = useParams<{ id?: string }>();
  const choix = createMemo(() => {
    for (const { boite, catalogue } of suivi.liste()) {
      const workflow = catalogue?.liste.find((w) => w.id === Number(params.id));
      if (workflow) return { boite, workflow };
    }
  });
  const erreurs = createMemo(() =>
    suivi.liste().filter((b) => b.catalogue?.erreur),
  );
  const charge = () => suivi.liste().every((b) => b.catalogue);
  return (
    <main class={styles.page}>
      <For each={erreurs()}>
        {(b) => (
          <div>
            {b.boite.adresse}
            <Indisponible relire={() => void suivi.relire(b.boite.id)} />
          </div>
        )}
      </For>
      <Show when={!charge()}>
        <p role="status">{t("workflowLoading")}</p>
      </Show>
      <Show when={params.id} fallback={<Tous suivi={suivi} />}>
        <Show
          when={choix()}
          fallback={
            <Show when={charge() && !erreurs().length}>
              <p>
                {t("workflowUnavailable")}{" "}
                <a href="/workflows">{t("allWorkflows")}</a>
              </p>
            </Show>
          }
        >
          {(actif) => (
            <Tableau
              conserver={props.conserver}
              suivi={suivi}
              workflow={actif().workflow}
              boite={actif().boite}
            />
          )}
        </Show>
      </Show>
    </main>
  );
}
