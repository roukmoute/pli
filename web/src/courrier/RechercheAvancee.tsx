import { For, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import { formateur } from "../i18n/dates";
import type { Courrier } from "../sync";
import {
  CHAMPS,
  type Champ,
  cherchable,
  type Demande,
  estPerimetre,
  type Filtres,
  lireFiltres,
  type Perimetre,
} from "../sync/recherche";
import styles from "./courrier.module.css";
import { nomDossier } from "./noms";

const LIBELLES: Record<Champ, CleLibelle> = {
  expediteur: "searchSender",
  destinataire: "searchRecipient",
  objet: "searchSubject",
  texte: "searchText",
  piece: "searchAttachmentName",
};

/** Vues où chercher, dans l’ordre du menu. */
const VUES: Perimetre[] = [
  "reception",
  "flux",
  "justificatifs",
  "favoris",
  "repondre_plus_tard",
  "de_cote",
];

const jours = formateur({ dateStyle: "long" });

/** Jour AAAA-MM-JJ tel qu’on le lit. */
export function jourLisible(jour: string) {
  const [annee, mois, quantieme] = jour.split("-").map(Number);
  return jours().format(new Date(annee, mois - 1, quantieme));
}

/** Un critère appliqué : son libellé, s’il se dit dans une phrase, et la demande sans lui. */
interface Critere {
  libelle: string;
  phrase: boolean;
  sans: Demande;
}

/** Critères appliqués d’une demande, hors saisie libre, chacun retirable seul. */
export function criteres(demande: Demande): Critere[] {
  const filtres = demande.filtres || {};
  const sans = (retire: Filtres) => ({
    ...demande,
    enLigne: false,
    filtres: { ...filtres, ...retire },
  });
  const liste: Critere[] = [];
  for (const champ of CHAMPS) {
    const valeur = filtres[champ];
    if (valeur)
      liste.push({
        libelle: `${t(LIBELLES[champ])} « ${valeur} »`,
        phrase: true,
        sans: sans({ [champ]: undefined }),
      });
  }
  if (filtres.pieces)
    liste.push({
      libelle: t("searchWithAttachment"),
      phrase: true,
      sans: sans({ pieces: undefined }),
    });
  for (const [borne, cle] of [
    ["depuis", "searchSinceDay"],
    ["jusqua", "searchUntilDay"],
  ] as const) {
    const jour = filtres[borne];
    if (jour)
      liste.push({
        libelle: `${t(cle)} ${jourLisible(jour)}`,
        phrase: true,
        sans: sans({ [borne]: undefined }),
      });
  }
  if (demande.sousDossiers)
    liste.push({
      libelle: t("searchSubfolders"),
      phrase: false,
      sans: { ...demande, enLigne: false, sousDossiers: false },
    });
  return liste;
}

function minuscule(texte: string) {
  return texte.charAt(0).toLocaleLowerCase("fr") + texte.slice(1);
}

/** Critères appliqués, chacun avec son bouton pour le retirer. */
export function CriteresActifs(props: {
  demande: Demande;
  changer: (demande: Demande) => void;
}) {
  const liste = () => criteres(props.demande);
  return (
    <Show when={liste().length}>
      <ul class={styles.puces} aria-label={t("searchActiveFilters")}>
        <For each={liste()}>
          {(critere) => (
            <li class={styles.puce}>
              <span>{critere.libelle}</span>
              <button
                type="button"
                class={styles.retirerPuce}
                aria-label={`${t("searchRemoveFilter")} ${critere.libelle}`}
                onClick={() => props.changer(critere.sans)}
              >
                ×
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

/**
 * Une recherche terminée sans résultat rappelle son périmètre et ses critères, et
 * propose de l’élargir : à tous les dossiers, aux sous-dossiers, sans les critères.
 */
export function AucunResultat(props: {
  demande: Demande;
  portee: string;
  changer: (demande: Demande) => void;
}) {
  const phrase = () => criteres(props.demande).filter((c) => c.phrase);
  const pour = () => {
    const requete = props.demande.requete;
    const libre = requete ? [`« ${requete} »`] : [];
    return [...libre, ...phrase().map((c) => minuscule(c.libelle))].join(", ");
  };
  const elargir = (plus: Partial<Demande>) =>
    props.changer({ ...props.demande, enLigne: false, ...plus });
  return (
    <div role="status" class={styles.vide}>
      <p>
        {t("searchNoResult")} {props.portee} {t("searchFor")} {pour()}.
      </p>
      <div class={styles.actionsRecherche}>
        <Show when={props.demande.perimetre !== "tout"}>
          <button
            type="button"
            class={styles.boutonRecherche}
            onClick={() => elargir({ perimetre: "tout", sousDossiers: false })}
          >
            {t("searchWidenAll")}
          </button>
        </Show>
        <Show
          when={
            props.demande.perimetre.startsWith("dossier/") &&
            !props.demande.sousDossiers
          }
        >
          <button
            type="button"
            class={styles.boutonRecherche}
            onClick={() => elargir({ sousDossiers: true })}
          >
            {t("searchWidenSubfolders")}
          </button>
        </Show>
        <Show when={cherchable(props.demande.requete) && phrase().length}>
          <button
            type="button"
            class={styles.boutonRecherche}
            onClick={() => elargir({ filtres: {} })}
          >
            {t("searchRemoveFilters")}
          </button>
        </Show>
      </div>
    </div>
  );
}

/** Demande décrite par le formulaire du panneau, la saisie libre et le tri gardés. */
function lireFormulaire(formulaire: HTMLFormElement, demande: Demande) {
  const donnees = new FormData(formulaire);
  const lire = (cle: string) => {
    const valeur = donnees.get(cle);
    return typeof valeur === "string" ? valeur : null;
  };
  const choisi = lire("perimetre") || "";
  const perimetre = estPerimetre(choisi) ? choisi : demande.perimetre;
  return {
    ...demande,
    perimetre,
    sousDossiers:
      perimetre.startsWith("dossier/") && lire("sous_dossiers") === "1",
    filtres: lireFiltres(lire),
    enLigne: false,
  };
}

/**
 * Panneau avancé de la page des résultats : expéditeur, destinataire, objet, texte, nom
 * de pièce, présence d’une pièce, jours de réception et périmètre.
 */
export function PanneauAvance(props: {
  demande: Demande;
  courrier: Courrier;
  nommer: (perimetre: Perimetre) => string;
  appliquer: (demande: Demande) => void;
}) {
  const filtres = () => props.demande.filtres || {};
  const catalogue = () => props.courrier.dossiers.etat();
  const dossiers = () => {
    const etat = catalogue();
    return etat.statut === "pret" ? etat.valeur : [];
  };
  const vues = () =>
    props.demande.perimetre === "tri" ? [...VUES, "tri" as const] : VUES;
  return (
    <details class={styles.panneau}>
      <summary>{t("searchAdvanced")}</summary>
      <form
        class={styles.champsAvances}
        onSubmit={(evenement) => {
          evenement.preventDefault();
          props.appliquer(
            lireFormulaire(evenement.currentTarget, props.demande),
          );
        }}
      >
        <For each={CHAMPS}>
          {(champ) => (
            <label>
              {t(LIBELLES[champ])}
              <input
                type="text"
                name={champ}
                maxlength={256}
                value={filtres()[champ] || ""}
              />
            </label>
          )}
        </For>
        <label>
          {t("searchSinceDay")}
          <input type="date" name="depuis" value={filtres().depuis || ""} />
        </label>
        <label>
          {t("searchUntilDay")}
          <input type="date" name="jusqua" value={filtres().jusqua || ""} />
        </label>
        <label class={styles.caseAvancee}>
          <input
            type="checkbox"
            name="pieces"
            value="1"
            checked={Boolean(filtres().pieces)}
          />{" "}
          {t("searchWithAttachment")}
        </label>
        <label>
          {t("searchScope")}
          <select name="perimetre">
            <optgroup label={t("searchViews")}>
              <For each={vues()}>
                {(vue) => (
                  <option
                    value={vue}
                    selected={vue === props.demande.perimetre}
                  >
                    {props.nommer(vue)}
                  </option>
                )}
              </For>
            </optgroup>
            <option value="tout" selected={props.demande.perimetre === "tout"}>
              {t("searchEverywhere")}
            </option>
            <optgroup label={t("searchFolders")}>
              <For each={dossiers()} keyed={(d) => d.id}>
                {(dossier) => (
                  <option
                    value={`dossier/${dossier().id}`}
                    selected={
                      `dossier/${dossier().id}` === props.demande.perimetre
                    }
                  >
                    {nomDossier(catalogue(), dossier())}
                  </option>
                )}
              </For>
            </optgroup>
          </select>
        </label>
        <label class={styles.caseAvancee}>
          <input
            type="checkbox"
            name="sous_dossiers"
            value="1"
            checked={Boolean(props.demande.sousDossiers)}
          />{" "}
          {t("searchSubfolders")}
        </label>
        <button type="submit" class={styles.boutonRecherche}>
          {t("searchApply")}
        </button>
      </form>
    </details>
  );
}
