import { createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import type { request } from "../sync/api";
import {
  type Contenu,
  type Entete,
  imagesIntegrees,
  type Lectures,
} from "../sync/lecture";
import { comportement } from "../sync/preferences";
import { relireSansClic } from "../sync/relecture";
import { documentMessage } from "./document-message";
import { LettrePgp } from "./LettrePgp";
import styles from "./lecture.module.css";
import { PiecesRecues } from "./PiecesRecues";

// Date et heure complètes, réglées par la langue, le fuseau et le format choisis.
const instants = formateur({ dateStyle: "short", timeStyle: "medium" });

// Le cadre isolé ne donne pas accès à la hauteur du document. Estimer la
// place nécessaire sans charger d’image, y compris pour un message en cache.
function hauteur(contenu: Contenu) {
  if (contenu.images.length) return "long";
  if (contenu.html.length <= 180) return "court";
  return contenu.html.length <= 540 ? "moyen" : "long";
}

/**
 * Corps assaini d’un message, dans un cadre isolé. En aperçu, il tient dans une
 * hauteur fixe, sans images distantes ni pièces : une image lente garde sa place.
 */
export function Rendu(props: {
  id: string;
  contenu: Contenu;
  apercu?: boolean;
  /** Requête de la boîte de la lettre, pour ses images intégrées. */
  requete?: typeof request;
}) {
  const [distantes, autoriser] = createSignal(false);
  const [images, publier] = createSignal<ReadonlyMap<number, string>>(
    new Map(),
  );
  onSettled(() => {
    const chargement = new AbortController();
    void imagesIntegrees(
      props.id,
      props.contenu,
      chargement.signal,
      props.requete,
    ).then((images) => {
      if (!chargement.signal.aborted && images.size) publier(images);
    });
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
            data-hauteur={hauteur(props.contenu)}
            title={t(props.apercu ? "bodyPreview" : "body")}
            sandbox={document.sandbox}
            referrerpolicy="no-referrer"
            srcdoc={document.srcdoc}
          />
        )}
      </Show>
      <Show when={!props.apercu && props.contenu.pieces.length}>
        <PiecesRecues id={props.id} pieces={props.contenu.pieces} />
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
    // Le contenu promis « à la reconnexion » arrive sans nouveau clic.
    const arreter = relireSansClic(
      ressource.charger,
      () => !disponible(),
      () => Boolean(dateCache()),
    );
    if (props.lectureSeule) return arreter;
    if (!props.message.non_lu) {
      // Un échec de classement hors ligne ne remet pas en cause le statut déjà lu.
      void props.cache
        .ouvrir(props.message.id, props.fil, "reopen")
        .catch(() => {});
    } else if (comportement().luALOuverture) marquer();
    return arreter;
  });
  return (
    <div class={styles.lecture}>
      <Show when={dateCache()}>
        {(date) => (
          <p role="status">
            {t("cachedAt")}{" "}
            <time datetime={new Date(date()).toISOString()}>
              {instants().format(date())}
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
        {(contenu) => (
          <>
            <Show when={contenu.pgp}>
              <LettrePgp
                message={props.message}
                contenu={contenu}
                trousseau={props.cache.trousseau}
              />
            </Show>
            {/* Chiffrée, la lettre n’a pas de rendu lisible : elle se déchiffre ici. */}
            <Show when={contenu.pgp !== "chiffre"}>
              <Rendu id={props.message.id} contenu={contenu} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
