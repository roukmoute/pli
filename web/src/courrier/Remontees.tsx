import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import { lectureUnique } from "../sync/au-retour";
import {
  type AccesRemontees,
  type Remontee,
  type Remontees,
  remontees,
} from "../sync/remontees";
import layout from "./courrier.module.css";

const date = formateur({ dateStyle: "medium", timeStyle: "short" });

/** L’objet, qui ouvre le fil quand sa copie est classée, et les destinataires. */
function Lettre(props: { remontee: Remontee }) {
  const objet = () => props.remontee.objet || t("noSubject");
  return (
    <>
      <Show when={props.remontee.fil} fallback={<strong>{objet()}</strong>}>
        {(fil) => (
          <a href={`/fil/${encodeURIComponent(fil())}`}>
            <strong>{objet()}</strong>
          </a>
        )}
      </Show>
      <span class={layout.destinatairesRemontee}>
        {t("to")} {props.remontee.destinataires.join(", ")}
      </span>
    </>
  );
}

/**
 * Fils remontés en tête de la Réception. La boîte les lit au premier affichage de la
 * section, puis au retour sur l’onglet : revenir d’un fil à la liste ne les redemande pas.
 */
export function creerRemonteesDeTete(acces: AccesRemontees = remontees) {
  const [liste, publier] = createSignal<Remontee[]>([]);
  async function charger() {
    try {
      const lu = await acces.lire();
      // La Réception se passe de cette section, même devant une réponse inattendue.
      publier(Array.isArray(lu.remontees) ? lu.remontees : []);
    } catch {
      // La Réception se passe de cette section.
    }
  }
  async function retirer(id: string) {
    publier(liste().filter((r) => r.id !== id));
    await acces.retirer(id).catch(() => charger());
  }
  return { liste, ...lectureUnique(charger), retirer };
}
export type RemonteesDeTete = ReturnType<typeof creerRemonteesDeTete>;

/**
 * « Remontés », en tête de la Réception, comme chez HEY : les fils restés sans réponse à
 * la date choisie à l’envoi. « Retirer » les ôte de la liste.
 */
export function SectionRemontees(props: { remontees: RemonteesDeTete }) {
  onSettled(() => props.remontees.assurer());
  return (
    <Show when={props.remontees.liste().length}>
      <section
        class={layout.sectionRemontees}
        aria-labelledby="remontees-titre"
      >
        <h2 id="remontees-titre" class={layout.titreRemontees}>
          {t("bubbledUp")}
        </h2>
        <ul class={layout.listeRemontees}>
          <For each={props.remontees.liste()}>
            {(r) => (
              <li class={layout.remontee}>
                <Lettre remontee={r} />
                <time>{date().format(r.remonte_le * 1000)}</time>
                <button
                  type="button"
                  class={layout.retraitRemontee}
                  onClick={() => void props.remontees.retirer(r.id)}
                >
                  {t("bubbleUpDismiss")}
                </button>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}

/**
 * « Va remonter », comme chez HEY : les lettres envoyées dont le fil remontera à la date
 * choisie si personne ne répond. Une réponse les fait arriver aussitôt dans la Réception.
 */
export default function PageRemontees(props: { acces?: AccesRemontees }) {
  const acces = props.acces ?? remontees;
  const [etat, publier] = createSignal<Remontees>();
  const [echec, signaler] = createSignal(false);
  async function charger() {
    try {
      publier(await acces.lire());
      signaler(false);
    } catch {
      signaler(true);
    }
  }
  onSettled(() => void charger());
  async function annuler(id: string) {
    await acces.retirer(id).catch(() => {});
    await charger();
  }
  return (
    <main class={layout.defilement}>
      <div class={layout.pageCompte}>
        <h1>{t("willBubbleUp")}</h1>
        <p>{t("willBubbleUpIntro")}</p>
        <Show when={echec()}>
          <p role="alert">{t("bubbleUpsUnavailable")}</p>
        </Show>
        <Show when={etat()}>
          {(lu) => (
            <Show
              when={lu().a_venir.length}
              fallback={<p>{t("bubbleUpsNone")}</p>}
            >
              <ul class={layout.listeRemontees}>
                <For each={lu().a_venir}>
                  {(r) => (
                    <li class={layout.remontee}>
                      <Lettre remontee={r} />
                      <span>
                        {t("bubbleUpOn")}{" "}
                        <time>{date().format(r.remonte_le * 1000)}</time>
                      </span>
                      <button
                        type="button"
                        class={layout.retraitRemontee}
                        onClick={() => void annuler(r.id)}
                      >
                        {t("bubbleUpCancel")}
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </div>
    </main>
  );
}
