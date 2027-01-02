import { useNavigate } from "@solidjs/router";
import { createEffect, createSignal, For, Show } from "solid-js";
import { Avatar } from "../../components/Avatar";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import { cheminDuFil } from "../../sync/actions-unifiees";
import { requeteDe } from "../../sync/api";
import { basculerAppareil } from "../../sync/cache";
import { memoriserPage, ouvrirDansBoite } from "../../sync/onglet";
import { type BoiteLiee, lireSession } from "../../sync/session";
import type { Carte, Etape, Suivi, Workflow } from "../../sync/workflows";
import { Confirmation } from "../Archives";
import {
  ChangerEtape,
  Indisponible,
  Panneau,
  Saisie,
  titreEtape,
} from "./Commandes";
import styles from "./workflows.module.css";

interface TableauProps {
  suivi: Suivi;
  workflow: Workflow;
  boite: BoiteLiee;
  conserver: () => Promise<string | undefined>;
}

function cartesDuTableau(props: TableauProps) {
  const [cartes, afficher] = createSignal(new Map<string, Carte>());
  const [erreur, signaler] = createSignal<boolean>();
  const [essai, relire] = createSignal(Symbol());
  createEffect(
    () => [props.workflow, essai()] as const,
    ([workflow]) => {
      const controle = new AbortController();
      signaler(false);
      const compte = props.boite.id;
      async function lire() {
        try {
          const rep = await requeteDe(compte)(
            `/workflows/${workflow.id}`,
            "GET",
            undefined,
            controle.signal,
          );
          const resultat: Carte[] = await rep.json();
          if (!controle.signal.aborted)
            afficher(new Map(resultat.map((c) => [c.fil, c])));
        } catch {
          if (!controle.signal.aborted) signaler(true);
        }
      }
      if (workflow.etapes.some((e) => e.fils.length)) void lire();
      else afficher(new Map());
      return () => controle.abort();
    },
  );
  return { cartes, erreur, reessayer: () => relire(Symbol()) };
}

function navigation(props: TableauProps) {
  const naviguer = useNavigate();
  const [obstacle, signaler] = createSignal("");
  async function ouvrir(fil: string) {
    const compte = props.boite.id;
    const chemin = cheminDuFil({ original: fil });
    const retour = `/workflows/${props.workflow.id}`;
    if (compte === props.suivi.compte) {
      naviguer(chemin, { state: { retour } });
      return;
    }
    try {
      const session = await lireSession(compte);
      const erreur = await props.conserver();
      if (erreur) {
        signaler(erreur);
        return;
      }
      await basculerAppareil(session);
      memoriserPage(compte, { chemin, retour });
      ouvrirDansBoite(compte, chemin);
    } catch {
      signaler(t("mailboxUnavailable"));
    }
  }
  return { ouvrir, obstacle };
}

function glisserDeposer(props: TableauProps) {
  const [sur, survoler] = createSignal<number>();
  let origine: { fil: string; etape: number } | undefined;
  function commencer(e: DragEvent, fil: string, etape: number) {
    origine = { fil, etape };
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-pli-fil", fil);
    }
  }
  function finir() {
    origine = undefined;
    survoler(undefined);
  }
  function entrer(e: DragEvent, etape: number) {
    if (!origine || origine.etape === etape) return;
    e.preventDefault();
    survoler(etape);
  }
  function deposer(e: DragEvent, etape: number) {
    e.preventDefault();
    if (origine && origine.etape !== etape) {
      void props.suivi.agir(
        props.boite.id,
        { action: "classer", etape, fils: [origine.fil] },
        "workflowMoved",
      );
    }
    finir();
  }
  return { commencer, finir, entrer, deposer, sur };
}

function Fiche(
  props: TableauProps & {
    carte: Carte;
    etape: Etape;
    modification: boolean;
    ouvrir: (fil: string) => Promise<void>;
    glisser: ReturnType<typeof glisserDeposer>;
  },
) {
  const titre = () => props.carte.objet || t("noSubject");
  return (
    <article
      class={styles.carte}
      draggable="true"
      onDragStart={(e) =>
        props.glisser.commencer(e, props.carte.fil, props.etape.id)
      }
      onDragEnd={props.glisser.finir}
    >
      <button
        type="button"
        class={styles.ouvrir}
        onClick={() => void props.ouvrir(props.carte.fil)}
      >
        <strong>{titre()}</strong>
        <span>
          {props.carte.nombre}{" "}
          {t(props.carte.nombre === 1 ? "workflowMail" : "workflowMails")}
        </span>
        <span class={styles.avatars}>
          <Avatar nom={props.boite.nom || props.boite.adresse} />
          <Avatar nom={props.carte.nom || t("unknownSender")} />
        </span>
      </button>
      <Show
        when={props.modification}
        fallback={
          <ChangerEtape
            compte={props.boite.id}
            workflow={props.workflow}
            suivi={props.suivi}
            fil={props.carte.fil}
            titre={titre()}
            etape={props.etape}
          />
        }
      >
        <button
          type="button"
          class={styles.retirer}
          aria-label={`${t("workflowRemove")} · ${titre()}`}
          onClick={() =>
            void props.suivi.agir(
              props.boite.id,
              {
                action: "retirer",
                workflow: props.workflow.id,
                fil: props.carte.fil,
              },
              "workflowRemoved",
            )
          }
        >
          <Icone nom="fermer" libelle={t("workflowRemove")} />
        </button>
      </Show>
    </article>
  );
}

function Options(
  props: TableauProps & { etape?: Etape; modifier: () => void },
) {
  const naviguer = useNavigate();
  const [ancre, ouvrir] = createSignal<DOMRect>();
  const [retrait, demander] = createSignal(false);
  const effacer = () =>
    t(props.etape ? "workflowDeleteStage" : "workflowDelete");
  const editer = () => t(props.etape ? "workflowEditStage" : "workflowRename");
  const options = () =>
    props.etape
      ? `${t("workflowMore")} · ${titreEtape(props.etape)}`
      : t("workflowOptions");
  async function supprimer() {
    demander(false);
    const resultat = await props.suivi.agir(
      props.boite.id,
      props.etape
        ? { action: "supprimer_etape", etape: props.etape.id }
        : { action: "supprimer", workflow: props.workflow.id },
      props.etape ? "workflowStageDeleted" : "workflowDeleted",
    );
    if (resultat && !props.etape) naviguer("/workflows", { replace: true });
  }
  return (
    <>
      <button
        type="button"
        class={props.etape ? styles.plus : styles.options}
        aria-label={options()}
        onClick={(e) => ouvrir(e.currentTarget.getBoundingClientRect())}
      >
        <Icone nom="plus" libelle={t("more")} />
        <Show when={!props.etape}>{t("workflowMore")}</Show>
      </button>
      <Show when={ancre()}>
        {(position) => (
          <Panneau
            titre={options()}
            ancre={position()}
            fermer={() => ouvrir(undefined)}
          >
            <button
              type="button"
              aria-label={editer()}
              onClick={() => {
                ouvrir(undefined);
                props.modifier();
              }}
            >
              <Icone nom="ecrire" libelle={editer()} />
              {editer()}
            </button>
            <Show
              when={!props.etape || props.workflow.etapes.length > 1}
              fallback={<small>{t("workflowOneStage")}</small>}
            >
              <button
                type="button"
                aria-label={effacer()}
                onClick={() => {
                  ouvrir(undefined);
                  demander(true);
                }}
              >
                <Icone nom="corbeille" libelle={effacer()} />
                {effacer()}
              </button>
            </Show>
          </Panneau>
        )}
      </Show>
      <Show when={retrait()}>
        <Confirmation
          titre={effacer()}
          portee={
            props.etape
              ? `${titreEtape(props.etape)} · ${t("workflowStageWarning")}`
              : `${props.workflow.nom} · ${t("workflowWarning")}`
          }
          confirmer={() => void supprimer()}
          renoncer={() => demander(false)}
        />
      </Show>
    </>
  );
}

function edition(props: TableauProps) {
  const [cible, modifier] = createSignal<"nom" | "ajout" | number>();
  const finir = () => modifier(undefined);
  async function enregistrer(nom: string) {
    const choix = cible();
    const workflow = props.workflow.id;
    if (choix === undefined) return;
    const resultat = await props.suivi.agir(
      props.boite.id,
      typeof choix === "number"
        ? { action: "renommer_etape", etape: choix, nom }
        : {
            action: choix === "nom" ? "renommer" : "ajouter_etape",
            workflow,
            nom,
          },
      choix === "nom" ? "workflowRenamed" : "workflowStageSaved",
    );
    if (resultat) finir();
  }
  return { cible, modifier, saisie: { annuler: finir, valider: enregistrer } };
}

export function Tableau(props: TableauProps) {
  const { cartes, erreur, reessayer } = cartesDuTableau(props);
  const { ouvrir, obstacle } = navigation(props);
  const glisser = glisserDeposer(props);
  const { cible, modifier, saisie } = edition(props);
  return (
    <section class={styles.tableau}>
      <button
        class={styles.nouveau}
        aria-label={t("workflowNewStage")}
        type="button"
        onClick={() => modifier("ajout")}
      >
        <Icone nom="ajouter" libelle={t("workflowNewStage")} />
        {t("workflowStage")}
      </button>
      <Show
        when={cible() === "nom"}
        fallback={
          <h1>
            <Icone nom="workflow" libelle={t("workflow")} />
            {props.workflow.nom}
          </h1>
        }
      >
        <Saisie
          {...saisie}
          initial={props.workflow.nom}
          libelle={t("workflowName")}
          occupe={props.suivi.occupe()}
        />
      </Show>
      <Show when={obstacle()}>
        <p role="alert">{obstacle()}</p>
      </Show>
      <Show when={erreur()}>
        <Indisponible relire={reessayer} />
      </Show>
      <Show when={props.workflow.etapes.every((e) => !e.fils.length)}>
        <p>{t("workflowHint")}</p>
      </Show>
      <div class={styles.etapes}>
        <For each={props.workflow.etapes} keyed={(e) => e.id}>
          {(etape) => (
            <section
              class={styles.etape}
              data-sur={glisser.sur() === etape().id ? "oui" : undefined}
              aria-label={titreEtape(etape())}
              onDragOver={(e) => glisser.entrer(e, etape().id)}
              onDrop={(e) => glisser.deposer(e, etape().id)}
            >
              <Show
                when={cible() === etape().id}
                fallback={
                  <>
                    <h2>{titreEtape(etape())}</h2>
                    <Options
                      {...props}
                      etape={etape()}
                      modifier={() => modifier(etape().id)}
                    />
                  </>
                }
              >
                <Saisie
                  {...saisie}
                  initial={titreEtape(etape())}
                  libelle={t("workflowStageName")}
                  occupe={props.suivi.occupe()}
                />
              </Show>
              <For each={etape().fils}>
                {(fil) => (
                  <Show when={cartes().get(fil)}>
                    {(carte) => (
                      <Fiche
                        {...props}
                        etape={etape()}
                        carte={carte()}
                        ouvrir={ouvrir}
                        glisser={glisser}
                        modification={cible() === etape().id}
                      />
                    )}
                  </Show>
                )}
              </For>
            </section>
          )}
        </For>
        <Show when={cible() === "ajout"}>
          <section class={styles.etape}>
            <Saisie
              {...saisie}
              initial={t("workflowUntitled")}
              libelle={t("workflowStageName")}
              occupe={props.suivi.occupe()}
            />
          </section>
        </Show>
      </div>
      <Options {...props} modifier={() => modifier("nom")} />
    </section>
  );
}
