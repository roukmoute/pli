import {
  createSignal,
  For,
  flush,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { type CleLibelle, t } from "../i18n";
import type { Dossier } from "../sync";
import {
  type Arborescence,
  type Changement,
  nomCourt,
  parentDe,
  parentsPossibles,
} from "../sync/arborescence";
import { Dialogue } from "./Archives";
import styles from "./courrier.module.css";
import { nomDossier } from "./noms";

// Ce que le webmail ou la messagerie répondent à un changement refusé.
const refus = new Map<string, CleLibelle>([
  ["nom_invalide", "folderNameInvalid"],
  ["dossier_existant", "folderExists"],
  ["parent_invalide", "folderParentInvalid"],
  ["dossier_refuse", "folderRefused"],
]);

// Sans choix, le dossier va à la racine de la boîte.
function parentChoisi(donnees: FormData) {
  return Number(donnees.get("parent")) || null;
}

function ChoixParent(props: {
  libelle: string;
  parents: Dossier[];
  arborescence: Arborescence;
  actuel?: number;
}) {
  return (
    <label>
      {props.libelle}
      <select name="parent">
        <option value="">{t("folderRoot")}</option>
        <For each={props.parents} keyed={(parent) => parent.id}>
          {(parent) => (
            <option value={parent().id} selected={parent().id === props.actuel}>
              {nomDossier(props.arborescence.etat(), parent())}
            </option>
          )}
        </For>
      </select>
    </label>
  );
}

// Un dossier personnel et ses commandes. Un formulaire les remplace le temps d’un changement.
function DossierGere(props: {
  dossier: Dossier;
  tous: Dossier[];
  arborescence: Arborescence;
}) {
  const [formulaire, choisir] = createSignal<"nom" | "place">();
  let ligne!: HTMLLIElement;
  const chemin = () => props.dossier.path;
  // Le focus suit : dans le formulaire qui s’ouvre, puis sur la première commande au retour.
  function montrer(suivant?: "nom" | "place") {
    choisir(suivant);
    flush();
    const premier = ligne.querySelector("input,select,button") as HTMLElement;
    premier.focus({ preventScroll: true });
  }
  async function enregistrer(e: SubmitEvent, changement: Changement) {
    e.preventDefault();
    if (await props.arborescence.modifier(props.dossier.id, changement))
      montrer();
  }
  const saisie = (e: SubmitEvent) =>
    new FormData(e.currentTarget as HTMLFormElement);
  const fin = () => (
    <>
      <button type="submit">{t("save")}</button>
      <button type="button" onClick={() => montrer()}>
        {t("cancel")}
      </button>
    </>
  );
  return (
    <li ref={ligne} class={styles.dossierGere}>
      <span>
        {chemin()}
        <Show when={props.dossier.hidden}>
          <span class={styles.masque}>{t("hiddenFolder")}</span>
        </Show>
      </span>
      <Switch>
        <Match when={formulaire() === "nom"}>
          <form
            class={styles.commandesDossier}
            onSubmit={(e) =>
              void enregistrer(e, {
                action: "renommer",
                nom: String(saisie(e).get("nom")),
              })
            }
          >
            <input
              name="nom"
              required
              maxlength="100"
              autocomplete="off"
              aria-label={`${t("folderNewName")} ${chemin()}`}
              value={nomCourt(props.dossier)}
            />
            {fin()}
          </form>
        </Match>
        <Match when={formulaire() === "place"}>
          <form
            class={styles.commandesDossier}
            onSubmit={(e) =>
              void enregistrer(e, {
                action: "deplacer",
                parent: parentChoisi(saisie(e)),
              })
            }
          >
            <ChoixParent
              libelle={`${t("move")} ${chemin()} ${t("folderInto")}`}
              parents={parentsPossibles(props.tous, props.dossier)}
              arborescence={props.arborescence}
              actuel={parentDe(props.tous, props.dossier)?.id}
            />
            {fin()}
          </form>
        </Match>
        <Match when={true}>
          <div class={styles.commandesDossier}>
            <button
              type="button"
              aria-label={`${t("rename")} ${chemin()}`}
              onClick={() => montrer("nom")}
            >
              {t("rename")}
            </button>
            <button
              type="button"
              aria-label={`${t("move")} ${chemin()}`}
              onClick={() => montrer("place")}
            >
              {t("move")}
            </button>
            <button
              type="button"
              aria-label={`${t(props.dossier.hidden ? "show" : "hide")} ${chemin()}`}
              onClick={() =>
                void props.arborescence.modifier(props.dossier.id, {
                  action: props.dossier.hidden ? "afficher" : "masquer",
                })
              }
            >
              {t(props.dossier.hidden ? "show" : "hide")}
            </button>
          </div>
        </Match>
      </Switch>
    </li>
  );
}

/**
 * Gestion de l’arborescence : créer un dossier, puis renommer, déplacer, masquer ou
 * réafficher les dossiers personnels. Les dossiers à rôle gardent leur nom et leur place.
 */
export function GestionDossiers(props: {
  arborescence: Arborescence;
  fermer: () => void;
}) {
  const arborescence = props.arborescence;
  const tous = () => {
    const etat = arborescence.etat();
    return etat.statut === "pret" ? etat.valeur : [];
  };
  const personnels = () => tous().filter((dossier) => dossier.role === null);
  // Liste jamais lue, ou restée telle qu’avant une relecture manquée.
  const indisponible = () => {
    const etat = arborescence.etat();
    return etat.statut === "erreur" || (etat.statut === "pret" && etat.perime);
  };
  // L’alerte d’un changement refusé ne survit pas à la fermeture.
  onSettled(() => {
    void arborescence.charger();
    return () => arborescence.oublier();
  });
  async function creer(e: SubmitEvent) {
    e.preventDefault();
    const formulaire = e.currentTarget as HTMLFormElement;
    const donnees = new FormData(formulaire);
    const nom = String(donnees.get("nom"));
    if (await arborescence.creer(nom, parentChoisi(donnees)))
      formulaire.reset();
  }
  return (
    <Dialogue
      titre={t("manageFolders")}
      renoncer={props.fermer}
      fermeture={t("closeDialog")}
    >
      <Show when={arborescence.echec()}>
        {(code) => (
          <p role="alert">{t(refus.get(code()) || "folderChangeError")}</p>
        )}
      </Show>
      <Show when={arborescence.enCours()}>
        <p role="status">{t("folderSaving")}</p>
      </Show>
      <form onSubmit={(e) => void creer(e)}>
        <label>
          {t("newFolder")}
          <input name="nom" required maxlength="100" autocomplete="off" />
        </label>
        <ChoixParent
          libelle={t("folderParent")}
          parents={parentsPossibles(tous())}
          arborescence={arborescence}
        />
        <button type="submit">{t("createFolder")}</button>
      </form>
      <Show when={indisponible()}>
        <p role="status">
          {t("foldersError")}{" "}
          <button type="button" onClick={() => void arborescence.charger()}>
            {t("retry")}
          </button>
        </p>
      </Show>
      <Switch>
        <Match when={arborescence.etat().statut === "chargement"}>
          <p role="status">{t("foldersLoading")}</p>
        </Match>
        <Match when={personnels().length}>
          <ul>
            <For each={personnels()} keyed={(dossier) => dossier.id}>
              {(dossier) => (
                <DossierGere
                  dossier={dossier()}
                  tous={tous()}
                  arborescence={arborescence}
                />
              )}
            </For>
          </ul>
        </Match>
        <Match when={arborescence.etat().statut === "pret"}>
          <p>{t("noPersonalFolder")}</p>
        </Match>
      </Switch>
    </Dialogue>
  );
}
