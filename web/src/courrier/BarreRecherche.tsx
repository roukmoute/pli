import { createSignal, Show } from "solid-js";
import { IndiceTouche, raccourciDe } from "../clavier/barre-selection";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier } from "../sync";
import type { Demande, PageRecherche } from "../sync/recherche";
import { dossierDeVue, dossiersDeDestination } from "../sync/roles";
import type { LotRecherche } from "../sync/selection-recherche";
import { ChoixDossier, CommandeArchiver } from "./Archives";
import styles from "./courrier.module.css";
import { PaletteSelection } from "./PaletteSelection";
import vue from "./recherche.module.css";

interface Barre {
  lot: LotRecherche;
  courrier: Courrier;
  demande: Demande;
  page: PageRecherche;
}

function Actions(props: Barre) {
  const [choix, proposer] = createSignal(false);
  const perimetre = () => props.demande.perimetre;
  const catalogue = () => props.courrier.dossiers.etat();
  const role = () => dossierDeVue(catalogue(), perimetre())?.role;
  const fils = () => [...props.lot.selection.choisis()];
  function partir(
    type: "archiver" | "corbeille" | "deplacer",
    dossier?: number,
  ) {
    if (props.lot.disponible())
      void props.lot.selection.partir(type, fils(), dossier);
  }
  return (
    <>
      <PaletteSelection
        selection={props.lot.selection}
        lot={fils}
        empilable={
          !props.demande.tri &&
          ["reception", "flux", "justificatifs"].includes(perimetre())
        }
      >
        <Show when={role() !== "archive"}>
          <CommandeArchiver
            class={styles.boutonLot}
            archives={props.courrier.archives}
            libelle={t("archiveSelection")}
            court={t("archiveShort")}
            raccourci="archiverSelection"
            lancer={() =>
              props.courrier.archives.avecDestination(() => partir("archiver"))
            }
          />
        </Show>
        <button
          type="button"
          class={styles.boutonLot}
          aria-label={t("move")}
          aria-haspopup="dialog"
          aria-expanded={choix() ? "true" : "false"}
          onClick={() => proposer(true)}
        >
          <Icone nom="dossier" libelle={t("moveTo")} />
          {t("move")}
        </button>
        <Show when={role() !== "trash"}>
          <button
            type="button"
            class={styles.boutonLot}
            aria-label={t("trashSelection")}
            {...raccourciDe("supprimerSelection")}
            onClick={() => partir("corbeille")}
          >
            <Icone nom="corbeille" libelle={t("trashSelection")} />
            {t("delete")}
            <IndiceTouche nom="supprimerSelection" />
          </button>
        </Show>
      </PaletteSelection>
      <Show when={choix()}>
        <ChoixDossier
          titre={t("moveTo")}
          aide={t("destinationHelp")}
          vide={t("restoreNoFolder")}
          dossiers={dossiersDeDestination(
            catalogue(),
            perimetre() === "tout" ? "favoris" : perimetre(),
          )}
          catalogue={catalogue()}
          choisir={(id) => partir("deplacer", id)}
          renoncer={() => proposer(false)}
        />
      </Show>
    </>
  );
}

export function BarreRecherche(props: Barre) {
  const nombre = () => props.lot.nombre();
  const actif = () => nombre() && props.lot.disponible();
  function afficherSeulement() {
    props.lot.selection.aucun();
    props.lot.selection.cocher(
      props.page.resultats.map((r) => r.fil),
      true,
    );
  }
  return (
    <>
      <div
        class={`${styles.selection} ${vue.barre}`}
        data-actif={actif() ? "oui" : undefined}
      >
        <h2>{t("searchMessages")}</h2>
        <label class={styles.touteLaPage} title={t("selectSearchAllHint")}>
          <input
            type="checkbox"
            checked={props.lot.tous()}
            prop:indeterminate={Boolean(nombre()) && !props.lot.tous()}
            disabled={!props.lot.disponible()}
            onChange={(e) =>
              e.currentTarget.checked
                ? void props.lot.tout()
                : props.lot.selection.aucun()
            }
          />
          {t("selectSearchAll")}
        </label>
        <Show
          when={
            props.page.curseur_suivant && !nombre() && props.lot.disponible()
          }
        >
          <button
            class={vue.affiches}
            type="button"
            onClick={afficherSeulement}
          >
            {t("selectSearchPage")}
          </button>
        </Show>
        <span role="status" aria-atomic="true">
          <Show when={props.lot.travail()}>
            {t(
              props.lot.travail() === "selection"
                ? "searchSelecting"
                : "searchApplying",
            )}
          </Show>
          <Show when={actif()}>
            {nombre()}{" "}
            {t(nombre() === 1 ? "selectedThread" : "selectedThreads")}
          </Show>
        </span>
        <Show when={actif()}>
          <Actions {...props} />
        </Show>
      </div>
      <Show when={props.lot.erreur() || props.lot.refus()}>
        <p role="alert" class={styles.echecSuite}>
          {t(
            props.lot.erreur() ? "searchSelectionFailed" : "searchRetryFailed",
          )}
        </p>
      </Show>
    </>
  );
}
