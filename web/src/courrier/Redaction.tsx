import { useLocation, useNavigate } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import { t } from "../i18n";
import type { Courrier } from "../sync";
import type { Redaction } from "../sync/redaction";
import layout from "./courrier.module.css";
import { ChampDestinataires } from "./Destinataires";
import { CommandeEnvoi, EtatEnvoi } from "./Envoi";
import { creerFermeture } from "./Fermeture";
import { PiecesJointes } from "./Pieces";
import styles from "./redaction.module.css";
import {
  cheminLettre,
  ecouterEnregistrement,
  erreurEnregistrement,
} from "./suivi";

// L’éditeur ne se charge qu’à la première rédaction.
const Editeur = lazy(() => import("./Editeur"));

function Formulaire(props: {
  redaction: Redaction;
  enregistrer: () => void;
  supprimer: () => void;
}) {
  const redaction = props.redaction;
  const [depot, survoler] = createSignal(false);
  let objet!: HTMLInputElement;
  // Seuls des fichiers se déposent ici : un texte glissé garde son comportement.
  function fichiersDe(e: DragEvent) {
    const glisses = e.dataTransfer;
    if (!glisses) return undefined;
    return glisses.types.includes("Files") ? glisses.files : undefined;
  }
  // Les champs reprennent le brouillon une fois, puis suivent la saisie.
  onSettled(() => {
    objet.value = redaction.contenu().objet;
  });
  return (
    <form
      class={styles.formulaire}
      data-depot={depot()}
      onSubmit={(e) => e.preventDefault()}
      onDragOver={(e) => {
        if (!fichiersDe(e)) return;
        e.preventDefault();
        survoler(true);
      }}
      onDragLeave={() => survoler(false)}
      onDrop={(e) => {
        const fichiers = fichiersDe(e);
        if (!fichiers) return;
        e.preventDefault();
        survoler(false);
        redaction.joindre(fichiers);
      }}
    >
      <Show when={depot()}>
        <p class={styles.depot}>{t("dropFiles")}</p>
      </Show>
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
      <PiecesJointes
        pieces={redaction.pieces}
        joindre={(fichiers) => redaction.joindre(fichiers)}
      />
      <div class={styles.pied}>
        <CommandeEnvoi envoi={redaction.envoi} />
        <Bouton onClick={() => props.enregistrer()}>{t("save")}</Bouton>
        <Show when={erreurEnregistrement(redaction.suivi())}>
          {(message) => <p role="alert">{message()}</p>}
        </Show>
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

function curseurRedaction(visible: () => boolean) {
  let reprendreFocus: (() => void) | undefined;
  let auRetour: (() => void) | undefined;
  function memoriser(champ: EventTarget | null) {
    if (champ instanceof HTMLInputElement) {
      if (champ.type !== "text") return;
      const { selectionStart, selectionEnd, selectionDirection } = champ;
      reprendreFocus = () => {
        champ.focus();
        champ.setSelectionRange(selectionStart, selectionEnd);
        champ.selectionDirection = selectionDirection;
      };
    } else if (champ instanceof HTMLElement && champ.isContentEditable) {
      const selection = window.getSelection();
      if (!selection?.anchorNode || !selection.focusNode) {
        reprendreFocus = () => champ.focus();
        return;
      }
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      reprendreFocus = () => {
        champ.focus();
        selection.setBaseAndExtent(
          anchorNode,
          anchorOffset,
          focusNode,
          focusOffset,
        );
      };
    }
  }
  createEffect(visible, (visible) => {
    if (visible && auRetour) {
      const restaurer = auRetour;
      auRetour = undefined;
      queueMicrotask(restaurer);
    }
  });
  return {
    memoriser,
    reduire() {
      memoriser(document.activeElement);
      auRetour = reprendreFocus;
    },
  };
}

function Page(props: {
  redaction: Redaction;
  visible: boolean;
  reduire: () => void;
  fermer: () => void;
}) {
  const redaction = props.redaction;
  const lieu = useLocation<{ retour?: string }>();
  onSettled(() => redaction.envoi.reprendre());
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
  const fermeture = creerFermeture(redaction, () => {
    props.fermer();
    retour();
  });
  const position = curseurRedaction(() => props.visible);
  // Le lien reste stable dès la première saisie locale, même hors ligne.
  createEffect(
    () => props.visible && redaction.adressable() && redaction.id,
    (id) => {
      if (id && lieu.pathname !== `/ecrire/${id}`)
        naviguer(`/ecrire/${id}`, {
          replace: true,
          state: lieu.state,
        });
    },
  );
  const enregistrer = () => redaction.enregistrer();
  createEffect(
    () => props.visible,
    (visible) => {
      if (visible) return ecouterEnregistrement(() => void enregistrer());
    },
  );

  return (
    <main
      hidden={!props.visible}
      class={layout.defilement}
      onFocusOut={(e) => position.memoriser(e.target)}
    >
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("compose")}</h1>
          <Show when={redaction.conflit()}>
            <span role="status">{t("draftConflict")}</span>
          </Show>
          <button
            type="button"
            class={styles.fermer}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              position.reduire();
              props.reduire();
              retour();
            }}
          >
            {t("minimizeCompose")}
          </button>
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
            <Show when={redaction.edition()} keyed>
              {(_edition) => (
                <Formulaire
                  redaction={redaction}
                  enregistrer={() => void enregistrer()}
                  supprimer={() => fermeture.supprimer()}
                />
              )}
            </Show>
          }
        >
          <Match when={redaction.envoi.verrouille()}>
            <EtatEnvoi envoi={redaction.envoi} />
          </Match>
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

/** La rédaction réduite reste montée : champs, sélection et transferts restent les mêmes. */
export default function EspaceRedaction(props: { courrier: Courrier }) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  const [reduites, garder] = createSignal<Redaction[]>([]);
  const active = createMemo(() => {
    const route = /^\/ecrire(?:\/([^/]+))?\/?$/.exec(lieu.pathname);
    return route
      ? untrack(() => props.courrier.redactions.ouvrir(route[1]))
      : undefined;
  });
  const pages = () => {
    const r = active();
    return r && !reduites().includes(r) ? [...reduites(), r] : reduites();
  };
  return (
    <>
      <For each={pages()} keyed={(r) => r}>
        {(item) => {
          const r = item();
          return (
            <Page
              redaction={r}
              visible={r === active()}
              reduire={() => garder(pages())}
              fermer={() => garder(reduites().filter((autre) => autre !== r))}
            />
          );
        }}
      </For>
      <aside
        class={styles.reduites}
        aria-label={t("resumeCompose")}
        hidden={!reduites().some((r) => r !== active())}
      >
        <For each={reduites().filter((r) => r !== active())} keyed={(r) => r}>
          {(r) => (
            <button
              type="button"
              class={styles.reprendre}
              onClick={() =>
                naviguer(`/ecrire/${r().id}`, {
                  state: { retour: lieu.pathname },
                })
              }
            >
              {t("resumeCompose")} · {r().contenu().objet || t("noSubject")}
            </button>
          )}
        </For>
      </aside>
    </>
  );
}
