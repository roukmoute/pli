import { createSignal, Loading, lazy, onCleanup, Show } from "solid-js";
import { t } from "../i18n";
import { type EntreeFichier, lireFichier } from "../sync/mes-fichiers";

const LecteurPiece = lazy(() => import("./LecteurPiece"));

/** Le téléchargement est en octets bruts. Ne jamais rendre le type fourni par l’importateur. */
async function lirePdf(id: string, signal: AbortSignal) {
  const octets = await lireFichier(id, signal);
  if ((await octets.slice(0, 5).text()) !== "%PDF-") {
    throw new Error("PDF attendu");
  }
  return octets.slice(0, octets.size, "application/pdf");
}

export function ApercuPdf(props: { fichier: EntreeFichier }) {
  const [lecture, afficher] = createSignal<
    "repos" | "enCours" | "erreur" | Blob
  >("repos");
  const controle = new AbortController();
  onCleanup(() => controle.abort());
  const apercu = () => {
    const valeur = lecture();
    return typeof valeur === "string" ? undefined : valeur;
  };
  async function ouvrir() {
    afficher("enCours");
    try {
      afficher(await lirePdf(props.fichier.id, controle.signal));
    } catch {
      afficher("erreur");
    }
  }
  return (
    <Show
      when={
        props.fichier.type === "application/pdf" ||
        /\.pdf$/i.test(props.fichier.nom)
      }
    >
      <button
        type="button"
        aria-label={`${t("preview")} ${props.fichier.nom}`}
        disabled={lecture() === "enCours"}
        onClick={() => void ouvrir()}
      >
        {lecture() === "enCours" ? t("previewLoading") : t("preview")}
      </button>
      <Show when={lecture() === "erreur"}>
        <span role="alert">{t("pdfPreviewError")}</span>
      </Show>
      <Show when={apercu()}>
        {(fichier) => (
          <Loading fallback={<p role="status">{t("previewLoading")}</p>}>
            <LecteurPiece
              nom={props.fichier.nom}
              fichier={fichier()}
              fermer={() => afficher("repos")}
            />
          </Loading>
        )}
      </Show>
    </Show>
  );
}
