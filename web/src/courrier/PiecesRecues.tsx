import { createSignal, For, Loading, lazy, Show } from "solid-js";
import { t } from "../i18n";
import { lirePiece, type PieceRecue } from "../sync/lecture";
import { importerFichier } from "../sync/mes-fichiers";
import styles from "./lecture.module.css";
import { messageMesFichiers } from "./refus-fichiers";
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
  | { etape: "apercu"; fichier: Blob }
  /** Une copie de la pièce est rangée dans « Mes fichiers », sous ce nom. */
  | { etape: "conservee"; nom: string }
  | { etape: "refus"; message: string };

/** Ce que devient une pièce lue : téléchargée, montrée, ou copiée dans « Mes fichiers ». */
type Suite = "telecharger" | "apercu" | "conserver";

// Le fichier rejoint les téléchargements du navigateur, sous son nom.
export function enregistrer(fichier: Blob, nom: string) {
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(fichier);
  lien.download = nom;
  lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 60_000);
}

export function CopieConservee(props: { nom: string }) {
  return (
    <p role="status">
      <a href="/fichiers/mes-fichiers">
        {t("myFilesCopyKept")} {props.nom}
      </a>
    </p>
  );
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
  const conservee = () => {
    const e = etat();
    return e.etape === "conservee" ? e.nom : undefined;
  };
  const refus = () => {
    const e = etat();
    return e.etape === "refus" ? e.message : undefined;
  };
  // Une lecture à la fois. Le serveur ne lit la pièce qu’à cette demande.
  async function lire(partie: string, suite: Suite) {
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
      if (suite === "apercu") return changer({ etape: "apercu", fichier });
      if (suite === "conserver") return await conserver(fichier);
      enregistrer(fichier, nom());
      changer({ etape: "repos" });
    } catch {
      changer(arret.signal.aborted ? { etape: "repos" } : { etape: "echec" });
    }
  }
  // La copie rejoint la racine de « Mes fichiers » ; un nom pris y devient « nom (2) ».
  async function conserver(fichier: Blob) {
    try {
      const rangee = await importerFichier(fichier, nom());
      changer({ etape: "conservee", nom: rangee.nom });
    } catch (erreur) {
      changer({ etape: "refus", message: messageMesFichiers(erreur) });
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
              onClick={() => void lire(partie(), "telecharger")}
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
                onClick={() => void lire(partie(), "apercu")}
              >
                {t("preview")}
              </button>
            </Show>
            <button
              type="button"
              aria-label={`${t("myFilesKeepCopy")} : ${nom()}`}
              onClick={() => void lire(partie(), "conserver")}
            >
              {t("myFilesKeepCopy")}
            </button>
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
      <Show when={conservee()}>
        {(rangee) => <CopieConservee nom={rangee()} />}
      </Show>
      <Show when={refus()}>{(message) => <p role="alert">{message()}</p>}</Show>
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
