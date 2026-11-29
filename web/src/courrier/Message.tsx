import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import {
  type Contenu,
  type Entete,
  imagesIntegrees,
  type Lectures,
} from "../sync/lecture";
import { documentMessage } from "./document-message";
import styles from "./lecture.module.css";

/**
 * Corps assaini d’un message, dans un cadre isolé. En aperçu, il tient dans une
 * hauteur fixe, sans images distantes ni pièces : une image lente garde sa place.
 */
export function Rendu(props: {
  id: string;
  contenu: Contenu;
  apercu?: boolean;
}) {
  const [distantes, autoriser] = createSignal(false);
  const [images, publier] = createSignal<ReadonlyMap<number, string>>(
    new Map(),
  );
  onSettled(() => {
    const chargement = new AbortController();
    void imagesIntegrees(props.id, props.contenu, chargement.signal).then(
      (images) => {
        if (!chargement.signal.aborted && images.size) publier(images);
      },
    );
    return () => chargement.abort();
  });
  return (
    <>
      <Show
        when={
          !props.apercu &&
          !distantes() &&
          props.contenu.images.some((i) => i.type === "distante")
        }
      >
        <button
          class={styles.distantes}
          type="button"
          onClick={() => autoriser(true)}
        >
          {t("externalImages")}
        </button>
      </Show>
      <Show when={documentMessage(props.contenu, distantes(), images())} keyed>
        {(document) => (
          <iframe
            class={props.apercu ? styles.apercu : styles.corps}
            tabindex={props.apercu ? "-1" : undefined}
            data-court={
              props.contenu.images.length === 0 &&
              props.contenu.html.length <= 180
                ? "true"
                : "false"
            }
            title={t(props.apercu ? "bodyPreview" : "body")}
            sandbox=""
            referrerpolicy="no-referrer"
            srcdoc={document}
          />
        )}
      </Show>
      <Show when={!props.apercu && props.contenu.pieces.length}>
        <ul class={styles.pieces} aria-label={t("attachments")}>
          <For each={props.contenu.pieces}>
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
    </>
  );
}

export function Message(props: {
  message: Entete;
  fil: string;
  cache: Lectures;
  lectureSeule?: boolean;
}) {
  const ressource = props.cache.corps(props.message.id);
  const [echec, signaler] = createSignal(false);
  const disponible = () => {
    const etat = ressource.etat();
    return etat.statut === "pret" && etat.valeur.etat === "disponible"
      ? etat.valeur.contenu
      : undefined;
  };
  function marquer() {
    signaler(false);
    void props.cache
      .ouvrir(props.message.id, props.fil)
      .catch(() => signaler(true));
  }
  const dateCache = () => {
    const e = ressource.etat();
    return e.statut === "pret" && e.dateCache;
  };
  onSettled(() => {
    if (!disponible() || dateCache()) void ressource.charger();
    if (!props.lectureSeule && props.message.non_lu) marquer();
  });
  return (
    <div class={styles.lecture}>
      <Show when={dateCache()}>
        {(date) => (
          <p role="status">
            {t("cachedAt")}{" "}
            <time datetime={new Date(date()).toISOString()}>
              {new Date(date()).toLocaleString("fr")}
            </time>
          </p>
        )}
      </Show>
      <Show when={echec()}>
        <p role="status">
          {t("readUnconfirmed")}{" "}
          <button type="button" onClick={marquer}>
            {t("retry")}
          </button>
        </p>
      </Show>
      <Show
        when={disponible()}
        keyed
        fallback={
          <Show
            when={ressource.etat().statut !== "chargement"}
            fallback={<p role="status">{t("messageLoading")}</p>}
          >
            <p role="status">
              {t("availableOnline")}{" "}
              <button type="button" onClick={() => void ressource.charger()}>
                {t("retry")}
              </button>
            </p>
          </Show>
        }
      >
        {(contenu) => <Rendu id={props.message.id} contenu={contenu} />}
      </Show>
    </div>
  );
}
