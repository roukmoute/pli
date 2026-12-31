import { useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import { Icone } from "../icons/Icone";
import { request } from "../sync/api";
import type { GenreReponse } from "../sync/brouillons-api";
import { type Entete, imagesIntegrees, type Lectures } from "../sync/lecture";
import { lienCompte } from "../sync/onglet";
import { documentMessage } from "./document-message";
import { Auteur, lienPersonne, TitreFil } from "./EnteteLecture";
import styles from "./lecture.module.css";
import { MenuMessage, Symbole } from "./MenuMessage";
import { Message } from "./Message";
import { CommandeReponse } from "./Reponse";

function participants(m: Entete) {
  return [
    m.nom || m.adresse,
    ...Object.values(m.destinataires)
      .flat()
      .map((c) => (c.name ? `${c.name} <${c.address}>` : c.address)),
  ]
    .filter(Boolean)
    .join(", ");
}
const date = formateur({
  dateStyle: "long",
  timeStyle: "short",
});

/** Affichage demandé depuis la barre du fil pour une lettre : en-têtes ou impression. */
export interface DemandeLettre {
  id: string;
  action: "entetes" | "papier";
}

export function ActionsMessage(props: {
  message: Entete;
  fil: string;
  cache: Lectures;
  ecrire: (genre: GenreReponse) => void;
  brouillon: (genre: GenreReponse) => string | undefined;
  enRedaction: boolean;
  /** Commandes propres au fil où la lettre se lit. */
  children?: JSX.Element;
  /** Demande venue de la barre du fil ; chaque demande est un nouvel objet. */
  demande?: () => DemandeLettre | undefined;
}) {
  const [deplie, deplier] = createSignal(false);
  const [entetes, montrer] = createSignal<string>();
  const [papier, imprimer] = createSignal<string>();
  const [erreur, signaler] = createSignal(false);
  let menu!: HTMLDetailsElement;
  let bouton!: HTMLElement;
  let lecture: symbol | undefined;
  onSettled(() => () => {
    lecture = undefined;
  });

  function replier() {
    menu.open = false;
    bouton.focus({ preventScroll: true });
  }
  // La barre du fil demande les en-têtes ou l’impression de cette lettre.
  createEffect(
    () => props.demande?.(),
    (demande) => {
      if (demande?.id === props.message.id) void afficher(demande.action);
    },
  );
  async function afficher(action: "entetes" | "papier") {
    const tour = Symbol();
    lecture = tour;
    replier();
    signaler(false);
    try {
      const m = props.message;
      if (action === "entetes") {
        const texte = await (
          await request(`/messages/${encodeURIComponent(m.id)}/headers`)
        ).text();
        if (tour !== lecture) return;
        montrer(texte);
      } else {
        const corps = props.cache.corps(m.id);
        if (!corps.valeur()) await corps.charger();
        const connu = corps.valeur();
        if (connu?.etat !== "disponible") throw Error();
        const images = await imagesIntegrees(m.id, connu.contenu);
        if (tour === lecture)
          imprimer(
            documentMessage(connu.contenu, false, images, {
              objet: m.objet || t("noSubject"),
              participants: participants(m),
              date: date().format(m.date * 1000),
            }).srcdoc,
          );
      }
    } catch {
      if (tour === lecture) signaler(true);
    }
  }
  return (
    <>
      <details
        name="actions-message"
        class={styles.plus}
        ref={menu}
        onToggle={(e) => deplier(e.currentTarget.open)}
        // Échap replie le menu et rend le focus à « Plus ».
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented || !menu.open) return;
          e.preventDefault();
          replier();
        }}
      >
        <summary
          ref={bouton}
          title={t("messageActions")}
          aria-label={`${t("more")} · ${t("messageActions")} · ${props.message.objet}`}
        >
          <Icone nom="plus" libelle={t("more")} />
        </summary>
        <Show when={deplie()}>
          <MenuMessage bouton={bouton} menu={menu}>
            <Show when={!props.enRedaction}>
              <div class={styles.principales}>
                <CommandeReponse
                  libelle="reply"
                  icone="repondre"
                  ouvrir={() => props.ecrire("reply")}
                  brouillon={props.brouillon("reply")}
                />
                <CommandeReponse
                  libelle="forward"
                  icone="transferer"
                  ouvrir={() => props.ecrire("forward")}
                  brouillon={props.brouillon("forward")}
                />
              </div>
            </Show>
            <Show when={lienPersonne(props.message.adresse)}>
              {(lien) => (
                <a
                  href={lien()}
                  state={JSON.stringify({
                    nom: props.message.nom,
                    fil: props.fil,
                  })}
                >
                  <Symbole nom="personne" libelle={t("viewSender")} />
                  <span>
                    {t("viewSender")}{" "}
                    <bdi>{props.message.nom || props.message.adresse}</bdi>
                  </span>
                </a>
              )}
            </Show>
            <button type="button" onClick={() => void afficher("entetes")}>
              <Symbole nom="brouillon" libelle={t("rawHeaders")} />
              {t("rawHeaders")}
            </button>
            <a
              href={lienCompte(
                `/api/v1/messages/${encodeURIComponent(props.message.id)}/eml`,
              )}
              download="message.eml"
              onClick={replier}
            >
              <Symbole nom="telecharger" libelle={t("originalFile")} />
              {t("originalFile")}
            </a>
            <button type="button" onClick={() => void afficher("papier")}>
              <Symbole nom="imprimer" libelle={t("printMessage")} />
              {t("printMessage")}
            </button>
            <CommandeReponse
              libelle="forwardFile"
              icone="pieceJointe"
              ouvrir={() => props.ecrire("forward-eml")}
              brouillon={props.brouillon("forward-eml")}
            />
            <a
              href={lienCompte(
                `/message/${encodeURIComponent(props.fil)}/${encodeURIComponent(props.message.id)}`,
                "boite",
              )}
              target="_blank"
              rel="noopener"
            >
              <Symbole nom="separer" libelle={t("separateMessage")} />
              {t("separateMessage")}
            </a>
            {props.children}
          </MenuMessage>
        </Show>
      </details>
      <Show when={entetes() !== undefined}>
        <section
          class={styles.entetes}
          aria-label={t("rawHeaders")}
          // Échap ferme les en-têtes, comme le bouton Fermer.
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            e.preventDefault();
            montrer(undefined);
            bouton.focus({ preventScroll: true });
          }}
        >
          <button
            type="button"
            ref={(fermer) =>
              queueMicrotask(() => fermer.focus({ preventScroll: true }))
            }
            onClick={() => {
              montrer(undefined);
              bouton.focus({ preventScroll: true });
            }}
          >
            {t("closeDialog")}
          </button>
          <pre>{entetes()}</pre>
        </section>
      </Show>
      <Show when={papier()} keyed>
        {(html) => (
          <iframe
            title={t("printMessage")}
            class={styles.papier}
            tabindex="-1"
            sandbox="allow-same-origin allow-modals"
            referrerpolicy="no-referrer"
            srcdoc={html}
            onLoad={(e) => {
              const feuille = e.currentTarget.contentWindow;
              if (feuille) {
                feuille.onafterprint = () => imprimer(undefined);
                feuille.print();
              }
            }}
          />
        )}
      </Show>
      <Show when={erreur()}>
        <p role="alert">{t("originalUnavailable")}</p>
      </Show>
    </>
  );
}

/** Ferme un onglet de lecture isolé. Si le navigateur le conserve, le lien ramène au fil. */
export function fermerOnglet(onglet: {
  history: { length: number };
  close(): void;
  closed: boolean;
}) {
  if (onglet.history.length !== 1) return false;
  onglet.close();
  return onglet.closed;
}

export function MessageSepare(props: { cache: Lectures }) {
  const p = useParams<{ fil: string; id: string }>();
  const fil = props.cache.fil(p.fil);
  onSettled(() => props.cache.consulter(p.fil));
  const message = () => {
    const etat = fil.etat();
    return etat.statut === "pret" && etat.valeur.find((m) => m.id === p.id);
  };
  const retour = () =>
    `/fil/${encodeURIComponent(p.fil)}/message/${encodeURIComponent(p.id)}`;
  return (
    <main class={styles.colonne}>
      <a
        class={styles.retour}
        href={retour()}
        onClick={(e) => {
          if (fermerOnglet(window)) e.preventDefault();
        }}
      >
        {t("closeMessage")}
      </a>
      <Show
        when={message()}
        keyed
        fallback={
          <p role="status">
            {t(
              fil.etat().statut === "chargement"
                ? "messageLoading"
                : "threadUnavailable",
            )}
          </p>
        }
      >
        {(m) => (
          <>
            <TitreFil objet={m.objet} messages={[m]} cache={props.cache} />
            <article class={styles.carte}>
              <header>
                <div class={styles.auteur}>
                  <Auteur message={m} cache={props.cache} />
                </div>
                <time class={styles.permalien}>
                  {date().format(m.date * 1000)}
                </time>
              </header>
              <Message
                message={m}
                fil={p.fil}
                cache={props.cache}
                lectureSeule
              />
            </article>
          </>
        )}
      </Show>
    </main>
  );
}
