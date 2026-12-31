import { createSignal, onCleanup, onSettled, Show } from "solid-js";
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
import { CadreLettre } from "./CadreLettre";
import { documentMessage } from "./document-message";
import { chargerImages } from "./images-distantes";
import { LettrePgp } from "./LettrePgp";
import styles from "./lecture.module.css";
import { PiecesRecues } from "./PiecesRecues";
import { examiner } from "./traceurs";

// Date et heure complètes, réglées par la langue, le fuseau et le format choisis.
const instants = formateur({ dateStyle: "short", timeStyle: "medium" });

// Réserver la place avant le chargement des images, même pour une lettre en cache.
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
  const [distantes, fournir] = createSignal(new Map<number, string>());
  const [etat, annoncer] = createSignal<"initial" | "enCours" | "termine">(
    "initial",
  );
  const controle = new AbortController();
  onCleanup(() => controle.abort());
  const disponibles = () => examiner(props.contenu).autorisables;
  async function autoriser() {
    annoncer("enCours");
    const cartes = await chargerImages(
      props.id,
      disponibles(),
      controle.signal,
      props.requete,
    );
    if (!controle.signal.aborted) {
      fournir(cartes);
      annoncer("termine");
    }
  }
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
      <Show when={!props.apercu && !distantes().size && disponibles().size}>
        <button
          class={styles.distantes}
          type="button"
          disabled={etat() === "enCours"}
          onClick={() => void autoriser()}
        >
          {t(etat() === "enCours" ? "loadingRemoteImages" : "externalImages")}
        </button>
      </Show>
      <Show
        when={etat() === "termine" && distantes().size < disponibles().size}
      >
        <p role="status">{t("someImagesMissing")}</p>
      </Show>
      <Show when={documentMessage(props.contenu, distantes(), images())} keyed>
        {(document) => (
          <CadreLettre
            id={props.id}
            document={document}
            hauteur={hauteur(props.contenu)}
            apercu={props.apercu}
            requete={props.requete}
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
              <Rendu
                id={props.message.id}
                contenu={contenu}
                requete={props.cache.requete}
              />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
