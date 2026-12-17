import { createSignal, For, Loading, lazy, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { ApiError } from "../sync/api";
import type { Modele, Modeles } from "../sync/modeles";
import type { Redaction } from "../sync/redaction";
import { Dialogue } from "./Archives";
import { ALaPlace } from "./BarreRedaction";
import type { Inserer } from "./Editeur";
import styles from "./redaction.module.css";
import { texteEnHtml } from "./texte";

// L’éditeur du corps d’un modèle ne se charge qu’à sa première modification.
const Editeur = lazy(() => import("./Editeur"));

/** Message d’un refus ou d’une panne des modèles. */
export function messageModeles(erreur: unknown) {
  const code = erreur instanceof ApiError ? erreur.code : undefined;
  if (code === "nom_pris") return t("templateNameTaken");
  if (code === "modele_invalide") return t("templateInvalid");
  return t("templatesUnavailable");
}

/** Les modèles lus, que le rendu suit : `valeur()` ne se relit pas d’elle-même. */
function lus(modeles: Modeles) {
  const etat = modeles.etat();
  return etat.statut === "pret" ? etat.valeur : undefined;
}

/** La liste des modèles du compte, chacun à choisir par son nom. */
function Choix(props: { modeles: Modeles; choisir: (modele: Modele) => void }) {
  const etat = () => props.modeles.etat();
  return (
    <Show
      when={etat().statut !== "erreur"}
      fallback={<p role="alert">{t("templatesUnavailable")}</p>}
    >
      <Show
        when={lus(props.modeles)}
        fallback={<p role="status">{t("templatesLoading")}</p>}
      >
        {(liste) => (
          <Show when={liste().length} fallback={<p>{t("templatesNone")}</p>}>
            <ul class={styles.modeles} aria-label={t("templates")}>
              <For each={liste()} keyed={(modele) => modele.id}>
                {(modele) => (
                  <li>
                    <button
                      type="button"
                      onClick={() => props.choisir(modele())}
                    >
                      {modele().nom}
                    </button>
                    <Show when={modele().objet}>
                      <span>{modele().objet}</span>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </Show>
  );
}

/**
 * Commandes des modèles dans la rédaction : en insérer un dans le brouillon, ou
 * enregistrer le brouillon comme modèle. L’insertion copie le contenu : le brouillon ne
 * garde aucun lien avec le modèle.
 */
export function ModelesRedaction(props: {
  redaction: Redaction;
  modeles: Modeles;
  inserer: () => Inserer | undefined;
  /** Le champ de l’objet, que le modèle remplit s’il est vide. */
  objet: () => HTMLInputElement | undefined;
}) {
  const [ouvert, ouvrir] = createSignal<"inserer" | "enregistrer">();
  // Modèle choisi pour un brouillon qui a déjà du texte : où l’insérer reste à décider.
  const [enAttente, attendre] = createSignal<Modele>();
  const [annonce, annoncer] = createSignal("");
  const [alerte, alerter] = createSignal("");
  // La liste se lit après le premier affichage de la rédaction, sans le retarder.
  onSettled(() => {
    void props.modeles.charger();
  });
  function fermer() {
    ouvrir(undefined);
    attendre(undefined);
  }
  function inserer(modele: Modele, remplacer: boolean) {
    props.inserer()?.({ texte: modele.texte, html: modele.html }, remplacer);
    const champ = props.objet();
    if (modele.objet && champ && (remplacer || !champ.value.trim())) {
      champ.value = modele.objet;
      props.redaction.modifier({ objet: modele.objet });
    }
    annoncer(`${t("templateInserted")} ${modele.nom}`);
    fermer();
  }
  function choisir(modele: Modele) {
    alerter("");
    if (props.redaction.contenu().texte.trim()) attendre(modele);
    else inserer(modele, true);
  }
  async function enregistrer(nom: string) {
    alerter("");
    const contenu = props.redaction.contenu();
    try {
      const cree = await props.modeles.creer({
        nom,
        objet: contenu.objet,
        texte: contenu.texte,
        html: contenu.html,
      });
      annoncer(`${t("templateSaved")} ${cree.nom}`);
      fermer();
    } catch (erreur) {
      alerter(messageModeles(erreur));
    }
  }
  return (
    <div class={styles.commandesModeles}>
      {/* Le corps reçoit le modèle une fois prêt : l’éditeur mis en forme se charge à part. */}
      <ALaPlace place="options">
        <button
          type="button"
          disabled={!props.inserer()}
          onClick={() => ouvrir("inserer")}
        >
          {t("templateInsert")}
        </button>
        <button type="button" onClick={() => ouvrir("enregistrer")}>
          {t("templateSave")}
        </button>
      </ALaPlace>
      <p role="status" class={styles.annonceModele}>
        {annonce()}
      </p>
      <Show when={ouvert() === "inserer"}>
        <Dialogue
          titre={t("templateInsert")}
          renoncer={fermer}
          fermeture={t("cancel")}
        >
          <Show
            when={enAttente()}
            fallback={<Choix modeles={props.modeles} choisir={choisir} />}
          >
            {(modele) => (
              <div class={styles.choixInsertion}>
                <p>{t("templateWhere")}</p>
                <button type="button" onClick={() => inserer(modele(), false)}>
                  {t("templateAtCursor")}
                </button>
                <button type="button" onClick={() => inserer(modele(), true)}>
                  {t("templateReplace")}
                </button>
              </div>
            )}
          </Show>
        </Dialogue>
      </Show>
      <Show when={ouvert() === "enregistrer"}>
        <Dialogue
          titre={t("templateSave")}
          renoncer={fermer}
          fermeture={t("cancel")}
        >
          <form
            class={styles.choixInsertion}
            onSubmit={(e) => {
              e.preventDefault();
              void enregistrer(
                String(new FormData(e.currentTarget).get("nom")),
              );
            }}
          >
            <label>
              {t("templateName")}
              <input
                name="nom"
                required
                maxlength="100"
                value={props.redaction.contenu().objet}
              />
            </label>
            <button type="submit">{t("save")}</button>
            <Show when={alerte()}>
              <p role="alert">{alerte()}</p>
            </Show>
          </form>
        </Dialogue>
      </Show>
    </div>
  );
}

/** Un modèle des réglages : son nom et son objet, ou le formulaire qui les modifie. */
function LigneModele(props: {
  modele: Modele;
  modeles: Modeles;
  agir: (action: () => Promise<unknown>, reussite: string) => Promise<boolean>;
}) {
  const [mode, choisir] = createSignal<"repos" | "modifier" | "supprimer">(
    "repos",
  );
  let corps = { html: props.modele.html, texte: props.modele.texte };
  return (
    <li>
      <Show when={mode() === "modifier"}>
        <form
          class={styles.formulaireModele}
          onSubmit={(e) => {
            e.preventDefault();
            const saisie = new FormData(e.currentTarget);
            const nom = String(saisie.get("nom"));
            void props
              .agir(
                () =>
                  props.modeles.modifier(props.modele.id, {
                    nom,
                    objet: String(saisie.get("objet")),
                    ...corps,
                  }),
                `${t("templateSaved")} ${nom.trim()}`,
              )
              .then((fait) => fait && choisir("repos"));
          }}
        >
          <label>
            {t("templateName")}
            <input
              name="nom"
              required
              maxlength="100"
              value={props.modele.nom}
            />
          </label>
          <label>
            {t("subject")}
            <input name="objet" maxlength="255" value={props.modele.objet} />
          </label>
          <Loading fallback={<p role="status">{t("editorLoading")}</p>}>
            <Editeur
              initial={props.modele.html || texteEnHtml(props.modele.texte)}
              libelle={t("templateBody")}
              changer={(html, texte) => {
                corps = { html, texte };
              }}
            />
          </Loading>
          <button type="submit">{t("save")}</button>
          <button type="button" onClick={() => choisir("repos")}>
            {t("cancel")}
          </button>
        </form>
      </Show>
      <Show when={mode() !== "modifier"}>
        <span class={styles.nomModele}>
          <strong>{props.modele.nom}</strong>
          <Show when={props.modele.objet}>
            <span>{props.modele.objet}</span>
          </Show>
        </span>
        <Show
          when={mode() === "supprimer"}
          fallback={
            <span class={styles.commandesModeles}>
              <button
                type="button"
                aria-label={`${t("templateEdit")} ${props.modele.nom}`}
                onClick={() => choisir("modifier")}
              >
                {t("templateEdit")}
              </button>
              <button
                type="button"
                aria-label={`${t("delete")} ${props.modele.nom}`}
                onClick={() => choisir("supprimer")}
              >
                {t("delete")}
              </button>
            </span>
          }
        >
          <span class={styles.commandesModeles}>
            <button
              type="button"
              onClick={() =>
                void props.agir(
                  () => props.modeles.supprimer(props.modele.id),
                  `${t("templateDeleted")} ${props.modele.nom}`,
                )
              }
            >
              {t("templateDeleteForGood")}
            </button>
            <button type="button" onClick={() => choisir("repos")}>
              {t("cancel")}
            </button>
          </span>
        </Show>
      </Show>
    </li>
  );
}

/** Section « Modèles » des réglages : modifier ou supprimer chaque modèle du compte. */
export function ReglagesModeles(props: { modeles: Modeles }) {
  const [annonce, annoncer] = createSignal("");
  const [alerte, alerter] = createSignal("");
  onSettled(() => {
    void props.modeles.charger();
  });
  async function agir(action: () => Promise<unknown>, reussite: string) {
    alerter("");
    annoncer("");
    try {
      await action();
      annoncer(reussite);
      return true;
    } catch (erreur) {
      alerter(messageModeles(erreur));
      return false;
    }
  }
  return (
    <section aria-labelledby="titre-modeles">
      <h2 id="titre-modeles">{t("templates")}</h2>
      <p>{t("templatesIntro")}</p>
      <p role="status" class={styles.annonceModele}>
        {annonce()}
      </p>
      <Show when={alerte()}>
        <p role="alert">{alerte()}</p>
      </Show>
      <Show
        when={props.modeles.etat().statut !== "erreur"}
        fallback={<p role="alert">{t("templatesUnavailable")}</p>}
      >
        <Show
          when={lus(props.modeles)}
          fallback={<p role="status">{t("templatesLoading")}</p>}
        >
          {(liste) => (
            <Show when={liste().length} fallback={<p>{t("templatesNone")}</p>}>
              <ul class={styles.modeles} aria-label={t("templates")}>
                <For each={liste()} keyed={(modele) => modele.id}>
                  {(modele) => (
                    <LigneModele
                      modele={modele()}
                      modeles={props.modeles}
                      agir={agir}
                    />
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </Show>
    </section>
  );
}
