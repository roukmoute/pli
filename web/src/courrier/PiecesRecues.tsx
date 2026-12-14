import { createSignal, For, Loading, lazy, Show } from "solid-js";
import { t } from "../i18n";
import { lirePiece, type PieceRecue } from "../sync/lecture";
import styles from "./lecture.module.css";
import { ecrireOctets } from "./taille";

// Le lecteur de pièces ne se charge qu’au premier aperçu.
const LecteurPiece = lazy(() => import("./LecteurPiece"));

// Formats que le navigateur montre sans exécuter de contenu actif.
export const APERCUS = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
];

type Etat =
  | { etape: "repos" }
  | { etape: "lecture"; recus: number; arret: AbortController }
  | { etape: "echec" }
  | { etape: "apercu"; fichier: Blob };

// Le fichier rejoint les téléchargements du navigateur, sous son nom.
export function enregistrer(fichier: Blob, nom: string) {
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(fichier);
  lien.download = nom;
  lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 60_000);
}

function Piece(props: { id: string; piece: PieceRecue }) {
  const [etat, changer] = createSignal<Etat>({ etape: "repos" });
  const nom = () => props.piece.nom || t("attachment");
  const servi = () => String(props.piece.servi);
  const lecture = () => {
    const e = etat();
    return e.etape === "lecture" ? e : undefined;
  };
  const apercu = () => {
    const e = etat();
    return e.etape === "apercu" ? e.fichier : undefined;
  };
  // Une lecture à la fois. Le serveur ne lit la pièce qu’à cette demande.
  async function lire(partie: string, voir: boolean) {
    if (lecture()) return;
    const arret = new AbortController();
    changer({ etape: "lecture", recus: 0, arret });
    try {
      const fichier = await lirePiece(
        props.id,
        { partie, servi: servi() },
        (recus) => changer({ etape: "lecture", recus, arret }),
        arret.signal,
      );
      if (voir) return changer({ etape: "apercu", fichier });
      enregistrer(fichier, nom());
      changer({ etape: "repos" });
    } catch {
      changer(arret.signal.aborted ? { etape: "repos" } : { etape: "echec" });
    }
  }
  return (
    <li>
      <strong>{nom()}</strong>{" "}
      <span>
        {props.piece.mime} · {ecrireOctets(props.piece.taille)}
      </span>
      <Show when={props.piece.partie}>
        {(partie) => (
          <span class={styles.commandesPiece}>
            <button
              type="button"
              aria-label={`${t("download")} ${nom()}`}
              onClick={() => void lire(partie(), false)}
            >
              {t("download")}
            </button>
            <Show
              when={
                APERCUS.includes(servi()) || servi().startsWith("text/plain")
              }
            >
              <button
                type="button"
                aria-label={`${t("preview")} ${nom()}`}
                onClick={() => void lire(partie(), true)}
              >
                {t("preview")}
              </button>
            </Show>
          </span>
        )}
      </Show>
      <Show when={lecture()}>
        {(encours) => (
          <span class={styles.commandesPiece}>
            <progress
              max={props.piece.taille}
              value={encours().recus}
              aria-label={`${t("downloadOf")} ${nom()}`}
            />
            <button
              type="button"
              aria-label={`${t("cancelDownloadOf")} ${nom()}`}
              onClick={() => encours().arret.abort()}
            >
              {t("cancel")}
            </button>
          </span>
        )}
      </Show>
      <Show when={etat().etape === "echec"}>
        <p role="alert">{t("downloadFailed")}</p>
      </Show>
      <Show when={apercu()}>
        {(fichier) => (
          <Loading fallback={<p role="status">{t("previewLoading")}</p>}>
            <LecteurPiece
              nom={nom()}
              fichier={fichier()}
              fermer={() => changer({ etape: "repos" })}
            />
          </Loading>
        )}
      </Show>
    </li>
  );
}

/**
 * Pièces d’une lettre reçue : leur nom, leur type, leur taille, puis de quoi les
 * télécharger ou en voir l’aperçu. Rien ne se télécharge avant la demande.
 */
export function PiecesRecues(props: { id: string; pieces: PieceRecue[] }) {
  return (
    <ul class={styles.pieces} aria-label={t("attachments")}>
      <For each={props.pieces}>
        {(piece) => <Piece id={props.id} piece={piece} />}
      </For>
    </ul>
  );
}
