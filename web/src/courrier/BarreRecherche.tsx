import { createMemo, createSignal, onSettled, Show } from "solid-js";
import { IndiceTouche, raccourciDe } from "../clavier/barre-selection";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier } from "../sync";
import { grouper, requeteDe } from "../sync/actions-unifiees";
import { dossiersRecus, visibles } from "../sync/pages-api";
import {
  type Demande,
  type PageRecherche,
  reunionPartielle,
} from "../sync/recherche";
import { dossierDeVue, dossiersDeDestination } from "../sync/roles";
import type { LotRecherche } from "../sync/selection-recherche";
import { ChoixDossier, CommandeArchiver } from "./Archives";
import styles from "./courrier.module.css";
import { PaletteSelection } from "./PaletteSelection";
import {
  BoutonArchivage,
  ChoixArchives,
  creerArchivage,
} from "./ReceptionCommune";
import vue from "./recherche.module.css";

interface Barre {
  lot: LotRecherche;
  courrier: Courrier;
  demande: Demande;
  page: PageRecherche;
}

function Actions(props: Barre) {
  const [choix, proposer] =
    createSignal<ReturnType<Courrier["dossiers"]["etat"]>>();
  const [erreur, signaler] = createSignal("");
  const perimetre = () => props.demande.perimetre;
  const catalogue = () => props.courrier.dossiers.etat();
  const role = () => dossierDeVue(catalogue(), perimetre())?.role;
  const fils = () => [...props.lot.selection.choisis()];
  const groupes = createMemo(() =>
    props.page.reunion ? grouper(fils()) : undefined,
  );
  const boites = props.page.reunion?.boites || [];
  let presente = true;
  const archives = creerArchivage({
    boites: () => boites,
    selection: props.lot.selection,
    signaler,
    presente: () => presente,
  });
  onSettled(() => () => {
    presente = false;
    archives.abandonner();
  });
  // Un numéro de dossier ne désigne une destination que dans une boîte.
  async function deplacer() {
    const selection = groupes();
    const compte = selection?.keys().next().value;
    if (!compte || compte === props.courrier.compte)
      return proposer(catalogue());
    signaler("");
    try {
      const r = await requeteDe(compte)("/folders");
      const valeur = visibles(dossiersRecus(await r.json()));
      if (presente && selection === groupes())
        proposer({ statut: "pret", valeur, perime: false });
    } catch {
      signaler(t("mailboxUnavailable"));
    }
  }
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
        <Show when={props.page.reunion}>
          <BoutonArchivage
            enCours={archives.enCours()}
            archiver={archives.archiver}
          />
        </Show>
        <Show when={!props.page.reunion && role() !== "archive"}>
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
        <Show when={(groupes()?.size || 1) === 1}>
          <button
            type="button"
            class={styles.boutonLot}
            aria-label={t("move")}
            aria-haspopup="dialog"
            aria-expanded={choix() ? "true" : "false"}
            onClick={() => void deplacer()}
          >
            <Icone nom="dossier" libelle={t("moveTo")} />
            {t("move")}
          </button>
        </Show>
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
      <ChoixArchives archivage={archives} />
      <Show when={erreur()}>
        <p role="alert">{erreur()}</p>
      </Show>
      <Show when={choix()}>
        {(liste) => (
          <ChoixDossier
            titre={t("moveTo")}
            aide={t("destinationHelp")}
            vide={t("restoreNoFolder")}
            dossiers={dossiersDeDestination(
              liste(),
              perimetre() === "tout" ? "favoris" : perimetre(),
            )}
            catalogue={liste()}
            choisir={(id) => partir("deplacer", id)}
            renoncer={() => proposer(undefined)}
          />
        )}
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
        <h2>
          {t("searchMessages")}
          <Show when={props.page.reunion}>
            <small class={vue.portee}>{t("allMailboxes")}</small>
          </Show>
        </h2>
        <label class={styles.touteLaPage} title={t("selectSearchAllHint")}>
          <input
            type="checkbox"
            checked={props.lot.tous()}
            prop:indeterminate={Boolean(nombre()) && !props.lot.tous()}
            disabled={!props.lot.disponible() || reunionPartielle(props.page)}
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
