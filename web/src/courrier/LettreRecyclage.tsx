import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  type Accessor,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Section } from "../sync";
import { rangFil } from "../sync/projection-tri";
import {
  type AccesRecyclage,
  type ActionLettre,
  recyclage,
} from "../sync/recyclage";
import type { LettreAccueil } from "../sync/session";
import { entete } from "./bienvenue/sujets";
import { ConfirmerGeste } from "./Confirmation";
import layout from "./courrier.module.css";
import { DateCourrier } from "./DateCourrier";
import lecture from "./lecture.module.css";
import styles from "./recyclage.module.css";
import { type LigneClassable, type Paquet, regrouper } from "./regroupement";

export function Sceau() {
  return (
    <span aria-hidden="true" role="img" class={styles.sceau}>
      Pli
    </span>
  );
}

function LigneAccueil(props: { lettre: LettreAccueil }) {
  const sujet = untrack(() => props.lettre.sujet);
  const contenu = () =>
    sujet
      ? entete(sujet)
      : { titre: t("recyclingLetterTitle"), extrait: t("recyclingLetterBody") };
  return (
    <li>
      <a
        class={`${layout.rangee} ${styles.lien}`}
        data-lettre={sujet ?? "recyclage"}
        href={sujet ? `/conseils/${sujet}` : "/recyclage/presentation"}
        state={JSON.stringify({
          retour: window.location.pathname + window.location.search,
        })}
      >
        <Sceau />
        <span class={layout.ligne}>
          <span class={layout.sr}>
            {t(props.lettre.nouvelle ? "unread" : "read")}
          </span>
          <span class={layout.correspondant}>{t("recyclingTeam")}</span>
          <span class={layout.objet}>{contenu().titre}</span>
          <span class={layout.extrait}>{contenu().extrait}</span>
          <span class={layout.date}>
            <DateCourrier instant={props.lettre.recu} />
          </span>
          <span class={layout.indicateurs}>
            <span class={layout.nombre}>1</span>
          </span>
        </span>
        <span class={styles.icone} aria-hidden="true">
          <Icone nom={sujet ? "aide" : "recyclage"} libelle={contenu().titre} />
        </span>
      </a>
    </li>
  );
}

function rangLettre(lettre: LettreAccueil) {
  return (lettre.lecture ?? lettre.recu) * 1_000_000;
}

/** Fusion chronologique dans la page affichée, sans modifier la pagination ni la sélection IMAP. */
export function GroupeFils<T extends LigneClassable>(props: {
  section: Section;
  fils: T[];
  presentation?: LettreAccueil[];
  children: (fil: Accessor<T>) => JSX.Element;
}) {
  const elements = createMemo((): (T | LettreAccueil)[] => {
    const lettres = props.presentation?.filter(
      (l) => l.nouvelle === (props.section === "nouveaux"),
    );
    if (!lettres?.length) return props.fils;
    const elements: (T | LettreAccueil)[] = [...props.fils];
    for (const lettre of lettres) {
      const place = elements.findIndex((f) =>
        "id" in f
          ? rangFil(f) <= rangLettre(lettre)
          : rangLettre(f) < rangLettre(lettre),
      );
      if (place < 0) elements.push(lettre);
      else elements.splice(place, 0, lettre);
    }
    return elements;
  });
  const lignes = createMemo(() => regrouper(elements()));
  return (
    <Show
      when={elements().length}
      fallback={
        <p class={layout.vide}>
          {t(props.section === "nouveaux" ? "emptyNew" : "emptySeen")}
        </p>
      }
    >
      <ul class={layout.fils}>
        <For
          each={lignes()}
          keyed={(f) =>
            "cle" in f
              ? f.cle
              : "id" in f
                ? `fil:${f.id}`
                : (f.sujet ?? "recyclage")
          }
        >
          {(element) => {
            const ligne = untrack(element);
            if ("cle" in ligne) {
              const paquet = element as Accessor<Paquet<T>>;
              const tete = () => paquet().fils[0];
              return (
                <li class={layout.paquet}>
                  <details>
                    <summary>
                      <strong>{tete().expediteur?.nom || tete().groupe}</strong>
                      <span>
                        {paquet().fils.length} {t("personThreads")}
                      </span>
                    </summary>
                    <ul class={layout.fils}>
                      <For each={paquet().fils} keyed={(f) => f.id}>
                        {props.children}
                      </For>
                    </ul>
                  </details>
                </li>
              );
            }
            return "id" in ligne ? (
              props.children(element as Accessor<T>)
            ) : (
              <LigneAccueil lettre={element() as LettreAccueil} />
            );
          }}
        </For>
      </ul>
    </Show>
  );
}

function LienReglages() {
  return (
    <a class={styles.action} href="/recyclage">
      {t("recyclingLetterLink")}
    </a>
  );
}

function Message(props: {
  adresse: string;
  recu?: number;
  children: JSX.Element;
}) {
  return (
    <article class={lecture.carte}>
      <header>
        <div class={lecture.auteur}>
          <Sceau />
          <div class={lecture.identite}>
            <strong>{t("recyclingTeam")}</strong>
            <span class={lecture.destinataires}>
              {t("to")} <bdi>{props.adresse}</bdi>
            </span>
          </div>
        </div>
        <Show when={props.recu}>
          {(date) => (
            <span class={lecture.permalien}>
              <DateCourrier instant={date()} />
            </span>
          )}
        </Show>
      </header>
      <div class={lecture.lecture}>
        <div class={styles.texte}>{props.children}</div>
      </div>
    </article>
  );
}

export function PresentationRecyclage(props: {
  adresse: string;
  lettre?: LettreAccueil;
  actualiser: (lettre?: LettreAccueil) => void;
  acces?: AccesRecyclage;
}) {
  const acces = props.acces ?? recyclage;
  return (
    <PresentationInterne
      adresse={props.adresse}
      lettre={props.lettre}
      titre={t("recyclingLetterTitle")}
      ouvrir={async () => {
        const lettre = props.lettre;
        if (!lettre) return;
        await acces.lirePresentation();
        props.actualiser({ ...lettre, nouvelle: false });
      }}
      classer={async (action) => {
        const recu = await acces.classerPresentation(action);
        props.actualiser(
          action === "retirer"
            ? undefined
            : { recu, nouvelle: action === "non_lue" },
        );
      }}
      lien={
        <a href="/recyclage">
          <span aria-hidden="true">
            <Icone nom="recyclage" libelle={t("recycling")} />
          </span>
          {t("recycling")}
        </a>
      }
    >
      <p>{t("recyclingLetterBody")}</p>
      <LienReglages />
      <p>{t("recyclingExamples")}</p>
      <blockquote>
        <p>{t("recyclingExampleNews")}</p>
        <p>{t("recyclingExampleReply")}</p>
        <p>{t("recyclingExampleKeep")}</p>
      </blockquote>
      <p>{t("recyclingLetterSafety")}</p>
      <LienReglages />
      <p>{t("recyclingThanks")}</p>
      <p>— {t("recyclingTeam")}</p>
    </PresentationInterne>
  );
}

export function PresentationInterne(props: {
  adresse: string;
  lettre?: LettreAccueil;
  titre: string;
  ouvrir: () => Promise<void>;
  classer: (action: ActionLettre) => Promise<void>;
  lien: JSX.Element;
  children: JSX.Element;
}) {
  const preparer = useContext(ConfirmerGeste);
  const naviguer = useNavigate();
  const [enCours, attendre] = createSignal(false);
  const [echec, signaler] = createSignal(false);

  async function enregistrer(operation: () => Promise<void>) {
    attendre(true);
    signaler(false);
    try {
      await operation();
    } catch {
      signaler(true);
    } finally {
      attendre(false);
    }
  }

  onSettled(() => {
    const lettre = props.lettre;
    if (lettre?.nouvelle) void enregistrer(props.ouvrir);
  });

  function classer(action: ActionLettre) {
    const confirmer = preparer();
    return enregistrer(async () => {
      await props.classer(action);
      const avis = {
        retirer: "messageRemoved",
        remettre: "messageRestored",
        non_lue: "messageUnread",
      } as const;
      confirmer({ avis: avis[action] });
      naviguer("/reception", { replace: true });
    });
  }

  return (
    <main class={`${layout.defilement} ${styles.fond}`}>
      <div class={lecture.colonne}>
        <div class={lecture.participants} aria-hidden="true">
          <Sceau />
          <Avatar nom={props.adresse} />
        </div>
        <h1>{props.titre}</h1>
        <Message adresse={props.adresse} recu={props.lettre?.recu}>
          {props.children}
        </Message>
        <footer class={styles.outils}>
          <Show when={echec()}>
            <p role="alert">{t("recyclingLetterError")}</p>
          </Show>
          {props.lien}
          <Show
            when={props.lettre}
            fallback={
              <button
                type="button"
                disabled={enCours()}
                onClick={() => void classer("remettre")}
              >
                <span aria-hidden="true">
                  <Icone nom="reception" libelle={t("inbox")} />
                </span>
                {t("recyclingRestore")}
              </button>
            }
          >
            <button
              type="button"
              disabled={enCours()}
              onClick={() => void classer("non_lue")}
            >
              <span aria-hidden="true">
                <Icone nom="nonLu" libelle={t("unread")} />
              </span>
              {t("markUnread")}
            </button>
            <button
              type="button"
              disabled={enCours()}
              onClick={() => void classer("retirer")}
            >
              <span aria-hidden="true">
                <Icone nom="fermer" libelle={t("recyclingDismiss")} />
              </span>
              {t("recyclingDismiss")}
            </button>
          </Show>
        </footer>
      </div>
    </main>
  );
}
