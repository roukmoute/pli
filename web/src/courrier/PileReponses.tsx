import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import { t } from "../i18n";
import { cheminDuFil } from "../sync/actions-unifiees";
import { brouillonsDe } from "../sync/brouillons-api";
import { basculerAppareil } from "../sync/cache";
import { filsDe, fusionnerFils } from "../sync/fenetre";
import type { Lectures } from "../sync/lecture";
import { ouvrirDansBoite } from "../sync/onglet";
import { CHEMIN_A_LA_SUITE, PILES } from "../sync/piles";
import { creerListeCommune, type FilRecu } from "../sync/reception-unifiee";
import { creerRedactions } from "../sync/redaction";
import { lireSession } from "../sync/session";
import type { Courrier } from "../sync/vues";
import { CarteReponse } from "./CarteReponse";
import cadre from "./courrier.module.css";
import { reperesDesBoites } from "./Etiquettes";
import { parBoite } from "./Flux";
import ReponseCommune from "./ReponseCommune";
import styles from "./reponses.module.css";

const { chemin, marque } = PILES[0];

/** Même pagination que la liste. Une réponse commune attend la dernière page avant de figer ses destinataires. */
function pileDe(courrier: Courrier, compte: number, toutes: boolean) {
  if (toutes) {
    const liste = creerListeCommune(marque);
    onSettled(liste.demarrer);
    return {
      fils: () => liste.fenetre()?.fils,
      boites: () => liste.fenetre()?.boites ?? [],
      erreur: liste.echec,
      charger: liste.actualiser,
      reste: liste.reste,
      suivante: liste.suivante,
      occupe: liste.occupe,
    };
  }
  const liste = courrier.obtenirVue(marque);
  onSettled(() => {
    void liste.charger();
    return courrier.afficherVue(liste);
  });
  const page = () => {
    const etat = liste.etat();
    if (etat.statut === "pret") return etat.valeur;
  };
  return {
    fils: () => {
      const p = page();
      if (p) return fusionnerFils(filsDe(p)).map((f) => ({ ...f, compte }));
    },
    boites: () => [],
    erreur: () => liste.etat().statut === "erreur" || liste.suite.echec(),
    charger: liste.charger,
    reste: () => Boolean(page()?.curseur_suivant),
    suivante: liste.suite.charger,
    occupe: liste.suite.enCours,
  };
}

interface OptionsPile {
  courrier: Courrier;
  compte: number;
  lecturesDe: (compte: number) => Lectures;
  toutes: boolean;
  retour: JSX.Element;
}

export default function PileReponses(props: OptionsPile) {
  const contexte = createMemo(() => ({ toutes: props.toutes }));
  return (
    <Show keyed when={contexte()}>
      {(choix) => <Pile {...props} toutes={choix.toutes} />}
    </Show>
  );
}

function Pile(props: OptionsPile) {
  const lieu = useLocation();
  const nav = useNavigate();
  const commune = () => lieu.search === "?ensemble";
  const pile = pileDe(props.courrier, props.compte, props.toutes);
  const reperes = createMemo(() => reperesDesBoites(pile.boites()));
  const fils = createMemo(pile.fils);
  const [erreur, signaler] = createSignal("");
  const redactionsDe = parBoite(
    props.compte,
    props.courrier.redactions,
    (compte) =>
      creerRedactions(brouillonsDe(compte), undefined, undefined, compte),
  );
  let zone!: HTMLElement;
  createEffect(commune, () => {
    zone.scrollTop = 0;
  });
  async function ouvrir(fil: FilRecu) {
    const cible = cheminDuFil({ original: fil.id, message: fil.message });
    if (fil.compte === props.compte) {
      nav(cible, { state: { retour: chemin, origine: marque } });
      return;
    }
    try {
      const session = await lireSession(fil.compte);
      const obstacle = await props.courrier.redactions.avantChangement();
      if (obstacle) return signaler(obstacle);
      await basculerAppareil(session);
      ouvrirDansBoite(fil.compte, cible);
    } catch {
      signaler(t("mailboxUnavailable"));
    }
  }
  function defiler() {
    if (
      !commune() &&
      zone.scrollHeight - zone.scrollTop - zone.clientHeight < 600
    )
      void pile.suivante();
  }
  return (
    <main class={styles.pile} ref={zone} onScroll={defiler}>
      <header class={styles.titre}>
        <h1 class={commune() ? undefined : cadre.titreSuite}>
          {t(commune() ? "togetherTitle" : "replyLater")}
        </h1>
        <p>{t(commune() ? "togetherIntro" : "focusIntro")}</p>
        <Show when={!commune() && fils()?.length}>
          <a href={`${chemin}?ensemble`}>{t("focusTogether")}</a>
        </Show>
      </header>
      <Show when={erreur()}>
        {(message) => <p role="alert">{message()}</p>}
      </Show>
      <Show when={pile.erreur()}>
        <p role="alert">
          {t(fils() ? "moreThreadsError" : "listError")}{" "}
          <button
            type="button"
            onClick={() =>
              void (pile.reste() ? pile.suivante() : pile.charger())
            }
          >
            {t("retry")}
          </button>
        </p>
      </Show>
      <Show
        when={fils()}
        fallback={
          <Show when={!pile.erreur()}>
            <p role="status">{t("replyInOrderLoading")}</p>
          </Show>
        }
      >
        <Show
          when={commune()}
          fallback={
            <>
              <For
                each={fils()}
                keyed={(f) => `${f.compte}:${f.id}`}
                fallback={<p role="status">{t("replyInOrderEmpty")}</p>}
              >
                {(fil) => (
                  <CarteReponse
                    fil={fil()}
                    boite={reperes().get(fil().compte)}
                    lectures={props.lecturesDe(fil().compte)}
                    redactions={redactionsDe(fil().compte)}
                    ouvrir={() => void ouvrir(fil())}
                  />
                )}
              </For>
              <Show when={pile.reste() && !pile.erreur()}>
                <button
                  type="button"
                  disabled={pile.occupe()}
                  onClick={() => void pile.suivante()}
                >
                  {t("moreThreads")}
                </button>
              </Show>
            </>
          }
        >
          <Ensemble pile={pile} fils={fils()} lecturesDe={props.lecturesDe} />
        </Show>
      </Show>
      <nav class={styles.liens}>
        <Show
          when={commune()}
          fallback={
            <>
              <Show when={!props.toutes && fils()?.length}>
                <a href={CHEMIN_A_LA_SUITE}>{t("replyInOrder")}</a>
              </Show>
              <a href={`${chemin}?liste`}>{t("focusList")}</a>
              {props.retour}
            </>
          }
        >
          <a href={chemin}>{t("backToStack")}</a>
        </Show>
      </nav>
    </main>
  );
}

function Ensemble(props: {
  pile: ReturnType<typeof pileDe>;
  fils: FilRecu[] | undefined;
  lecturesDe: (compte: number) => Lectures;
}) {
  const [lot, figer] = createSignal<FilRecu[]>();
  createEffect(
    () => !lot() && !props.pile.occupe() && !props.pile.erreur() && props.fils,
    (liste) => {
      if (!liste) return;
      if (props.pile.reste()) void props.pile.suivante();
      else figer(liste);
    },
  );
  return (
    <Show
      when={lot()}
      fallback={
        <Show when={!props.pile.erreur()}>
          <p role="status">{t("replyInOrderLoading")}</p>
        </Show>
      }
    >
      {(liste) => (
        <ReponseCommune
          fils={liste()}
          lecturesDe={props.lecturesDe}
          reperes={reperesDesBoites(props.pile.boites())}
        />
      )}
    </Show>
  );
}
