import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import { t } from "../i18n";
import {
  type ContenuDossier,
  creerDossier,
  type EntreeFichier,
  importerFichier,
  lireDossier,
  lireFichier,
  modifierEntree,
  supprimerEntree,
} from "../sync/mes-fichiers";
import { ApercuPdf } from "./ApercuPdf";
import { Dialogue } from "./Archives";
import layout from "./courrier.module.css";
import styles from "./fichiers.module.css";
import { LiensDuFichier } from "./Liens";
import { dates } from "./Ligne";
import { enregistrer } from "./PiecesRecues";
import { messageMesFichiers } from "./refus-fichiers";
import { ecrireTaille } from "./taille";

/** Relire le dossier à la navigation et après une copie depuis la galerie. */
function creerNavigation(derniereCopie?: () => string | undefined) {
  const [dossier, ouvrir] = createSignal<string | null>(null);
  const [contenu, garder] = createSignal<ContenuDossier>();
  const [etat, changer] = createSignal<"chargement" | "pret" | "erreur">(
    "chargement",
  );
  let arret = new AbortController();
  async function charger(id = dossier()) {
    arret.abort();
    const controle = new AbortController();
    arret = controle;
    try {
      const lu = await lireDossier(id, controle.signal);
      if (arret !== controle) return;
      garder(lu);
      changer("pret");
    } catch {
      if (arret === controle) changer("erreur");
    }
  }
  createEffect(
    () => [dossier(), derniereCopie?.()] as const,
    ([id]) => {
      changer("chargement");
      void charger(id);
    },
  );
  onCleanup(() => arret.abort());
  return { dossier, ouvrir, contenu, etat, charger };
}
type Navigation = ReturnType<typeof creerNavigation>;

/** Chemin du dossier ouvert : « Mes fichiers », puis chaque dossier jusqu’à lui. */
function Chemin(props: { navigation: Navigation }) {
  const chemin = () => props.navigation.contenu()?.chemin ?? [];
  return (
    <nav aria-label={t("myFilesPath")}>
      <ol class={styles.chemin}>
        <li>
          <button
            type="button"
            aria-current={chemin().length ? undefined : "page"}
            onClick={() => props.navigation.ouvrir(null)}
          >
            {t("myFiles")}
          </button>
        </li>
        <For each={chemin()}>
          {(repere, rang) => (
            <li>
              <button
                type="button"
                aria-current={
                  rang() === chemin().length - 1 ? "page" : undefined
                }
                onClick={() => props.navigation.ouvrir(repere.id)}
              >
                {repere.nom}
              </button>
            </li>
          )}
        </For>
      </ol>
    </nav>
  );
}

/** La vue d’ensemble ouvre les fichiers. L’onglet dédié permet aussi de les organiser. */
function Commandes(props: {
  apercu?: boolean;
  entree: EntreeFichier;
  parent: string | null | undefined;
  dossiers: EntreeFichier[];
  agir: (action: () => Promise<unknown>, reussite: string) => Promise<boolean>;
}) {
  const [mode, choisir] = createSignal<"repos" | "renommer" | "supprimer">(
    "repos",
  );
  const [partages, montrerPartages] = createSignal(false);
  const nom = () => props.entree.nom;
  const destinations = () =>
    props.dossiers.filter((d) => d.id !== props.entree.id);
  return (
    <Show
      when={mode() === "repos"}
      fallback={
        <Show
          when={mode() === "renommer"}
          fallback={
            <>
              <button
                type="button"
                onClick={() =>
                  void props.agir(
                    () => supprimerEntree(props.entree.id),
                    `${t("myFilesDeleted")} ${nom()}`,
                  )
                }
              >
                {t("myFilesDeleteForGood")}
              </button>
              <button type="button" onClick={() => choisir("repos")}>
                {t("cancel")}
              </button>
            </>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const saisi = new FormData(e.currentTarget).get("nom");
              // Renommée, l’entrée referme son formulaire.
              void props
                .agir(
                  () => modifierEntree(props.entree, { nom: String(saisi) }),
                  `${t("myFilesRenamed")} ${String(saisi).trim()}`,
                )
                .then((faite) => faite && choisir("repos"));
            }}
          >
            <label>
              {t("myFilesNewName")}
              <input name="nom" value={nom()} required maxlength="255" />
            </label>
            <button type="submit">{t("rename")}</button>
            <button type="button" onClick={() => choisir("repos")}>
              {t("cancel")}
            </button>
          </form>
        </Show>
      }
    >
      <Show when={props.entree.genre === "fichier"}>
        <ApercuPdf fichier={props.entree} />
        <button
          type="button"
          aria-label={`${t("download")} ${nom()}`}
          onClick={() =>
            void props.agir(
              async () =>
                enregistrer(await lireFichier(props.entree.id), nom()),
              "",
            )
          }
        >
          {t("download")}
        </button>
      </Show>
      <Show when={!props.apercu}>
        <Show when={props.entree.genre === "fichier"}>
          <button
            type="button"
            aria-label={`${t("shareLinks")} ${nom()}`}
            onClick={() => montrerPartages(true)}
          >
            {t("shareLinks")}
          </button>
          <Show when={partages()}>
            <LiensDuFichier
              fichier={props.entree}
              fermer={() => montrerPartages(false)}
            />
          </Show>
        </Show>
        <button
          type="button"
          aria-label={`${t("rename")} ${nom()}`}
          onClick={() => choisir("renommer")}
        >
          {t("rename")}
        </button>
        <Show when={props.parent !== undefined || destinations().length}>
          <select
            aria-label={`${t("myFilesMoveTo")} ${nom()}`}
            onChange={(e) => {
              const vers = e.currentTarget.value;
              e.currentTarget.value = "";
              void props.agir(
                () =>
                  modifierEntree(props.entree, {
                    dossier: vers === "parent" ? (props.parent ?? null) : vers,
                  }),
                `${t("myFilesMoved")} ${nom()}`,
              );
            }}
          >
            <option value="">{t("myFilesMoveTo")}</option>
            <Show when={props.parent !== undefined}>
              <option value="parent">{t("myFilesParent")}</option>
            </Show>
            <For each={destinations()}>
              {(dossier) => <option value={dossier.id}>{dossier.nom}</option>}
            </For>
          </select>
        </Show>
        <button
          type="button"
          aria-label={`${t("delete")} ${nom()}`}
          onClick={() => choisir("supprimer")}
        >
          {t("delete")}
        </button>
      </Show>
    </Show>
  );
}

/** Onglet « Mes fichiers » : l’espace du compte, les dossiers et leurs fichiers. */
export function MesFichiers(props: {
  apercu?: boolean;
  derniereCopie?: string;
}) {
  const navigation = creerNavigation(() => props.derniereCopie);
  const [alerte, alerter] = createSignal("");
  const [annonce, annoncer] = createSignal("");
  let choix!: HTMLInputElement;
  const entrees = createMemo(() => {
    const toutes = navigation.contenu()?.entrees ?? [];
    return props.apercu
      ? [...toutes].sort((a, b) => b.modifie - a.modifie)
      : toutes;
  });
  const dossiers = () => entrees().filter((e) => e.genre === "dossier");
  // Dossier parent du dossier ouvert, `undefined` à la racine.
  const parent = () => {
    const chemin = navigation.contenu()?.chemin ?? [];
    return chemin.length ? (chemin.at(-2)?.id ?? null) : undefined;
  };
  async function agir(action: () => Promise<unknown>, reussite: string) {
    alerter("");
    annoncer("");
    try {
      await action();
      annoncer(reussite);
      await navigation.charger();
      return true;
    } catch (erreur) {
      alerter(messageMesFichiers(erreur));
      // Un refus peut venir d’un changement fait ailleurs : la liste se relit.
      await navigation.charger();
      return false;
    }
  }
  async function importer(fichiers: File[]) {
    for (const fichier of fichiers)
      await agir(
        () => importerFichier(fichier, fichier.name, navigation.dossier()),
        `${t("myFilesImported")} ${fichier.name}`,
      );
  }
  return (
    <section
      class={styles.mesFichiers}
      data-apercu={props.apercu}
      aria-label={t("myFiles")}
    >
      <Show when={props.apercu}>
        <h2 class={styles.rubrique}>{t("myFiles")}</h2>
      </Show>
      <Show when={!props.apercu}>
        <Show when={navigation.contenu()?.espace}>
          {(espace) => (
            <p class={styles.espace}>
              <meter
                min="0"
                max={espace().quota}
                value={espace().utilise}
                aria-label={t("myFilesSpace")}
              />
              {ecrireTaille(espace().utilise)} {t("myFilesUsedOf")}{" "}
              {ecrireTaille(espace().quota)}
            </p>
          )}
        </Show>
      </Show>
      <Show when={!props.apercu || navigation.dossier()}>
        <Chemin navigation={navigation} />
      </Show>
      <Show when={!props.apercu}>
        <div class={styles.commandes}>
          <input
            ref={choix}
            type="file"
            multiple
            class={layout.sr}
            tabindex="-1"
            aria-label={t("myFilesChoose")}
            onChange={(e) => {
              const fichiers = [...(e.currentTarget.files ?? [])];
              e.currentTarget.value = "";
              void importer(fichiers);
            }}
          />
          <button type="button" onClick={() => choix.click()}>
            {t("myFilesImport")}
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const formulaire = e.currentTarget;
              const nom = String(new FormData(formulaire).get("dossier"));
              void agir(
                () => creerDossier(nom, navigation.dossier()),
                `${t("myFilesFolderCreated")} ${nom.trim()}`,
              ).then(() => formulaire.reset());
            }}
          >
            <label>
              {t("myFilesFolderName")}
              <input name="dossier" required maxlength="255" />
            </label>
            <button type="submit">{t("myFilesNewFolder")}</button>
          </form>
        </div>
        <p role="status" class={styles.annonce}>
          {annonce()}
        </p>
      </Show>
      <Show when={alerte()}>
        <p role="alert">{alerte()}</p>
      </Show>
      <Show
        when={navigation.etat() !== "erreur"}
        fallback={<p role="alert">{t("myFilesUnavailable")}</p>}
      >
        <Show
          when={entrees().length}
          fallback={
            <Show when={navigation.etat() === "pret"}>
              <p>
                {props.apercu && !navigation.dossier()
                  ? t("noSavedFiles")
                  : t("myFilesEmpty")}
              </p>
            </Show>
          }
        >
          <ul class={styles.entrees} aria-label={t("myFilesEntries")}>
            <For each={entrees()} keyed={(entree) => entree.id}>
              {(entree) => (
                <li data-genre={entree().genre}>
                  <Show
                    when={entree().genre === "dossier"}
                    fallback={
                      <span class={styles.nom}>
                        <strong>{entree().nom}</strong>{" "}
                        <span>{ecrireTaille(entree().taille)}</span>{" "}
                        <time
                          datetime={new Date(
                            entree().modifie * 1000,
                          ).toISOString()}
                        >
                          {dates().format(entree().modifie * 1000)}
                        </time>
                      </span>
                    }
                  >
                    <button
                      type="button"
                      class={styles.nom}
                      onClick={() => navigation.ouvrir(entree().id)}
                    >
                      {entree().nom}
                    </button>
                  </Show>
                  <span class={styles.commandes}>
                    <Commandes
                      apercu={props.apercu}
                      entree={entree()}
                      parent={parent()}
                      dossiers={dossiers()}
                      agir={agir}
                    />
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </section>
  );
}

/**
 * Choix d’un fichier de « Mes fichiers » à joindre : on parcourt les dossiers et on
 * choisit un fichier, que la rédaction joint en copie figée.
 */
export function ChoixMesFichiers(props: {
  choisir: (fichier: EntreeFichier) => void;
  fermer: () => void;
  /** Titre de la boîte ; par défaut, celui d’une pièce jointe. */
  titre?: string;
}) {
  const navigation = creerNavigation();
  const entrees = () => navigation.contenu()?.entrees ?? [];
  return (
    <Dialogue
      titre={props.titre ?? t("myFilesAttach")}
      renoncer={props.fermer}
      fermeture={t("cancel")}
    >
      <Chemin navigation={navigation} />
      <Show
        when={navigation.etat() !== "erreur"}
        fallback={<p role="alert">{t("myFilesUnavailable")}</p>}
      >
        <Show
          when={entrees().length}
          fallback={
            <Show when={navigation.etat() === "pret"}>
              <p>{t("myFilesEmpty")}</p>
            </Show>
          }
        >
          <ul class={styles.entrees} aria-label={t("myFilesEntries")}>
            <For each={entrees()} keyed={(entree) => entree.id}>
              {(entree) => (
                <li data-genre={entree().genre}>
                  <button
                    type="button"
                    onClick={() =>
                      entree().genre === "dossier"
                        ? navigation.ouvrir(entree().id)
                        : props.choisir(entree())
                    }
                  >
                    {entree().nom}
                  </button>
                  <Show when={entree().genre === "fichier"}>
                    <span>{ecrireTaille(entree().taille)}</span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </Dialogue>
  );
}
