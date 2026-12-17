import { createSignal, For, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Kdrive } from "../sync/kdrive";
import type { EtatPiece, Piece, Pieces } from "../sync/pieces";
import { ALaPlace } from "./BarreRedaction";
import layout from "./courrier.module.css";
import { ChoixKdrive } from "./Kdrive";
import { ChoixMesFichiers } from "./MesFichiers";
import styles from "./redaction.module.css";
import { ecrireTaille } from "./taille";

const ETATS: Record<EtatPiece, CleLibelle> = {
  transfert: "syncing",
  complete: "fileAttached",
  annulee: "uploadCancelled",
  echec: "uploadFailed",
  a_rejoindre: "attachAgain",
  refusee: "fileTooBig",
  pleine: "myFilesFull",
  retrait_echoue: "removeFailed",
};
// Un transfert arrêté reprend là où le serveur l’a laissé ; faute de place, il repart une
// fois l’espace libéré.
const REPRISES: EtatPiece[] = ["annulee", "echec", "pleine"];

// Dit où en est la pièce : son avancement, ou la raison de son arrêt.
function etat(piece: Piece) {
  if (piece.etat === "transfert") {
    const part = piece.taille
      ? Math.floor((piece.recu * 100) / piece.taille)
      : 0;
    return `${part} %`;
  }
  if (piece.etat === "refusee" && piece.tailleMax)
    return `${t("fileTooBigUpTo")} ${ecrireTaille(piece.tailleMax)}`;
  if (piece.etat === "pleine" && piece.necessaire !== undefined)
    return `${t("myFilesFull")} ${t("myFilesNeeded")} ${ecrireTaille(piece.necessaire)} · ${t("myFilesFree")} ${ecrireTaille(piece.libre ?? 0)}`;
  return t(ETATS[piece.etat]);
}

/**
 * Pièces jointes d’une rédaction : le bouton qui en ajoute et, pour chacune, son nom,
 * sa taille, son avancement et ses commandes.
 */
export function PiecesJointes(props: {
  pieces: Pieces;
  joindre: (fichiers: Iterable<File>) => void;
  /** kDrive de la boîte : sa commande ne paraît que s’il est permis et lié. */
  kdrive: Kdrive;
}) {
  let choix!: HTMLInputElement;
  const [parcourir, ouvrir] = createSignal(false);
  const [kdrive, ouvrirKdrive] = createSignal(false);
  const kdriveLie = () => {
    const etat = props.kdrive.etat();
    return Boolean(etat?.active && etat.liaison);
  };
  return (
    <div class={styles.pieces}>
      <input
        ref={choix}
        type="file"
        multiple
        class={layout.sr}
        tabindex="-1"
        aria-label={t("chooseFiles")}
        onChange={(e) => {
          const fichiers = e.currentTarget.files;
          if (fichiers) props.joindre(fichiers);
          // Le même fichier peut être choisi à nouveau.
          e.currentTarget.value = "";
        }}
      />
      {/* Comme chez HEY, un trombone ouvre le choix des fichiers de l’appareil. */}
      <ALaPlace place="joindre">
        <button
          type="button"
          class={styles.icone}
          aria-label={t("attachFile")}
          onClick={() => choix.click()}
        >
          <Icone nom="pieceJointe" libelle={t("attachFile")} />
        </button>
      </ALaPlace>
      <ALaPlace place="options">
        <button type="button" onClick={() => ouvrir(true)}>
          {t("myFilesAttach")}
        </button>
        <Show when={kdriveLie()}>
          <button type="button" onClick={() => ouvrirKdrive(true)}>
            {t("kdriveAttach")}
          </button>
        </Show>
      </ALaPlace>
      <Show when={kdrive()}>
        <ChoixKdrive
          acces={props.kdrive.acces}
          fermer={() => ouvrirKdrive(false)}
          choisir={(element) => {
            ouvrirKdrive(false);
            void props.pieces.copierKdrive(element);
          }}
        />
      </Show>
      <Show when={parcourir()}>
        <ChoixMesFichiers
          fermer={() => ouvrir(false)}
          choisir={(fichier) => {
            ouvrir(false);
            void props.pieces.copier(fichier);
          }}
        />
      </Show>
      <Show when={props.pieces.liste().length}>
        <ul class={styles.jointes} aria-label={t("attachedFiles")}>
          <For each={props.pieces.liste()} keyed={(piece) => piece.id}>
            {(piece) => (
              <li data-etat={piece().etat}>
                <strong>{piece().nom}</strong>
                <span class={styles.tailleFichier}>
                  {ecrireTaille(piece().taille)}
                </span>
                <Show when={piece().etat === "transfert"}>
                  <progress
                    max={piece().taille}
                    value={piece().recu}
                    aria-label={`${t("uploadOf")} ${piece().nom}`}
                  />
                </Show>
                <span role="status" class={styles.avancement}>
                  {etat(piece())}
                </span>
                <Show
                  when={piece().etat === "transfert"}
                  fallback={
                    <>
                      <Show when={REPRISES.includes(piece().etat)}>
                        <button
                          type="button"
                          aria-label={`${t("resumeUploadOf")} ${piece().nom}`}
                          onClick={() => props.pieces.reprendre(piece().id)}
                        >
                          {t("resume")}
                        </button>
                      </Show>
                      <button
                        type="button"
                        aria-label={`${t("removeFile")} ${piece().nom}`}
                        onClick={() => void props.pieces.retirer(piece().id)}
                      >
                        {t("removeFile")}
                      </button>
                    </>
                  }
                >
                  <button
                    type="button"
                    aria-label={`${t("cancelUploadOf")} ${piece().nom}`}
                    onClick={() => props.pieces.annuler(piece().id)}
                  >
                    {t("cancel")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
