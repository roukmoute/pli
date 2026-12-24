import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import type { Entete, Lectures } from "../sync/lecture";
import type { FilRecu } from "../sync/reception-unifiee";
import type { Redaction, Redactions } from "../sync/redaction";
import { CorpsRedaction } from "./Corps";
import { EtatEnvoi } from "./Envoi";
import { EtiquetteBoite, type Repere } from "./Etiquettes";
import { objetDe } from "./Ligne";
import { Rendu } from "./Message";
import styles from "./reponses.module.css";
import { erreurEnregistrement } from "./suivi";
import { texteEnHtml } from "./texte";

const dates = formateur({ day: "numeric", month: "short" });
interface Cible {
  lettre: Entete;
  id?: string;
}

/** Privilégier la réponse entamée, même lorsqu’une autre lettre est arrivée depuis. */
function choisir(
  redactions: Redactions,
  lettres: Entete[] = [],
): Cible | undefined {
  const locales = redactions.reponsesLocales();
  const visibles = lettres.filter((m) => !m.dossier_corbeille);
  const id = (m: Entete) => locales.get(m.id)?.reply ?? m.brouillons?.reply;
  const lettre = visibles.filter(id).at(-1) ?? visibles.at(-1);
  if (lettre) return { lettre, id: id(lettre) };
}

export function CarteReponse(props: {
  fil: FilRecu;
  boite?: Repere;
  lectures: Lectures;
  redactions: Redactions;
  ouvrir: () => void;
}) {
  const fil = props.fil;
  let carte!: HTMLElement;
  const [cible, choisirCible] = createSignal<Cible>();
  const [echec, signaler] = createSignal(false);
  async function ouvrir() {
    signaler(false);
    const entree = props.lectures.fil(fil.id);
    await entree.charger();
    const cible = choisir(props.redactions, entree.valeur());
    if (!cible) return signaler(true);
    choisirCible(cible);
  }
  onSettled(() => {
    if (typeof IntersectionObserver === "undefined") return void ouvrir();
    const veille = new IntersectionObserver(
      (entrees) => {
        if (!entrees.some((e) => e.isIntersecting)) return;
        veille.disconnect();
        void ouvrir();
      },
      { root: carte.closest("main"), rootMargin: "600px 0px" },
    );
    veille.observe(carte);
    return () => veille.disconnect();
  });
  const cle = `${fil.compte}:${fil.id}`;
  return (
    <article
      ref={carte}
      class={styles.carte}
      data-fil={cle}
      aria-labelledby={`objet-${cle}`}
    >
      <h2>
        <button id={`objet-${cle}`} type="button" onClick={props.ouvrir}>
          {objetDe(fil)}
        </button>
        <Show when={props.boite}>{(b) => <EtiquetteBoite boite={b()} />}</Show>
      </h2>
      <Show
        when={cible()}
        fallback={
          <Show
            when={echec()}
            fallback={<p role="status">{t("threadLoading")}</p>}
          >
            <p role="alert">
              {t("threadUnavailable")}{" "}
              <button type="button" onClick={() => void ouvrir()}>
                {t("retry")}
              </button>
            </p>
          </Show>
        }
      >
        {(c) => {
          const m = c().lettre;
          const nom = m.nom || m.adresse || t("unknownSender");
          const date = new Date(m.date * 1000);
          const pour = m.destinataires.to
            ?.map((d) => (d.name ? `${d.name} <${d.address}>` : d.address))
            .join(", ");
          return (
            <>
              <header class={styles.auteur}>
                <Avatar nom={nom} />
                <div>
                  <strong title={m.adresse || undefined}>{nom}</strong>
                  <div>
                    <Show when={pour}>
                      {t("to")} {pour} ·{" "}
                    </Show>
                    <time datetime={date.toISOString()}>
                      {dates().format(date)}
                    </time>
                  </div>
                </div>
              </header>
              <div class={styles.duo}>
                <Lettre
                  message={m.id}
                  lectures={props.lectures}
                  ouvrir={props.ouvrir}
                />
                <Reponse cible={c()} redactions={props.redactions} />
              </div>
            </>
          );
        }}
      </Show>
    </article>
  );
}

/** Comme dans le Flux, une lettre affichée en passant garde son état de lecture. */
function Lettre(props: {
  message: string;
  lectures: Lectures;
  ouvrir: () => void;
}) {
  const corps = props.lectures.corps(props.message);
  onSettled(() => {
    void corps.charger();
  });
  const disponible = () => {
    const e = corps.etat();
    if (e.statut === "pret" && e.valeur.etat === "disponible")
      return e.valeur.contenu;
  };
  return (
    <div class={styles.lettre}>
      <Show
        when={disponible()}
        keyed
        fallback={
          <p role="status">
            {t(
              corps.etat().statut === "chargement"
                ? "messageLoading"
                : "feedLetterUnavailable",
            )}
          </p>
        }
      >
        {(contenu) => (
          <>
            <Show when={!contenu.pgp}>
              <Rendu
                id={props.message}
                contenu={{ ...contenu, pieces: [] }}
                requete={props.lectures.requete}
              />
            </Show>
            <Show when={contenu.pgp || contenu.pieces.length}>
              <button type="button" onClick={props.ouvrir}>
                {t("openThread")}
              </button>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

/** L’affichage seul ne crée aucun brouillon. La première saisie lance la préparation
 * et reste modifiable pendant le chargement de la signature et de la citation. */
function saisieReponse({ lettre, id }: Cible, redactions: Redactions) {
  let courante = id ? redactions.ouvrir(id) : undefined;
  const [edition, ouvrir] = createSignal(courante);
  const [texte, ecrire] = createSignal("");
  let minuterie: number | undefined;
  let reponse: Redaction | undefined;
  let citation: { texte: string; html: string };
  const prete = () => {
    const r = edition();
    if (r?.etat() === "pret") return r;
  };
  function modifier(r: Redaction, valeur: string) {
    r.modifier({
      texte: valeur + citation.texte,
      html:
        r.contenu().format === "texte"
          ? ""
          : texteEnHtml(valeur) + citation.html,
    });
  }
  createEffect(prete, (r) => {
    if (!r) return;
    r.envoi.reprendre();
    if (id) return;
    const contenu = r.contenu();
    citation = { texte: contenu.texte, html: contenu.html };
    reponse = r;
    modifier(r, texte());
    sauver();
  });
  function saisir(valeur: string) {
    ecrire(valeur);
    if (!courante) {
      courante = redactions.repondre(lettre.id, "reply");
      ouvrir(courante);
    }
    if (reponse) modifier(reponse, valeur);
  }
  // Les boîtes secondaires ne disposent pas du cache disque de la boîte active.
  function sauver() {
    window.clearTimeout(minuterie);
    const r = courante;
    if (r) minuterie = window.setTimeout(() => void r.enregistrer(), 650);
  }
  onSettled(() => () => {
    window.clearTimeout(minuterie);
    const r = edition();
    if (r?.aSauver()) void r.enregistrer();
  });
  return { edition, prete, texte, saisir, sauver };
}

function Reponse(props: { cible: Cible; redactions: Redactions }) {
  const { lettre, id } = props.cible;
  const { edition, prete, texte, saisir, sauver } = saisieReponse(
    props.cible,
    props.redactions,
  );
  const pour = (r: Redaction) =>
    Object.values(r.contenu().destinataires)
      .flat()
      .map((d) => d.address)
      .join(", ");
  const enPanne = () => {
    const r = edition();
    if (r && ["erreur", "introuvable"].includes(r.etat())) return r;
  };
  const sansObjet = () => prete()?.envoi.etat() === "objet";
  function envoyer() {
    const r = prete();
    if (r)
      void r.envoi.envoyer({ sortirDeLaPile: true, sansObjet: sansObjet() });
  }
  const obstacle = () => {
    const r = prete();
    if (!r) return;
    if (r.envoi.etat() === "refuse") return t("sendRefused");
    return r.envoi.erreur() || erreurEnregistrement(r.suivi());
  };
  return (
    <section
      class={styles.reponse}
      aria-label={t("replyInOrderAnswer")}
      onInput={sauver}
    >
      <Show
        when={!edition()?.envoi.verrouille()}
        fallback={
          <Show when={edition()}>{(r) => <EtatEnvoi envoi={r().envoi} />}</Show>
        }
      >
        <Show
          when={id}
          fallback={
            <textarea
              aria-label={t("replyInOrderAnswer")}
              rows="2"
              value={texte()}
              placeholder={t("focusHere")}
              onInput={(e) => saisir(e.currentTarget.value)}
            />
          }
        >
          <Show when={prete()}>
            {(r) => <CorpsRedaction redaction={r()} outils={() => false} />}
          </Show>
        </Show>
        <Show when={prete()}>
          {(r) => (
            <Show when={id || pour(r()) !== lettre.adresse}>
              <small>
                {t("replyTo")} {pour(r()) || t("noRecipientYet")}
              </small>
            </Show>
          )}
        </Show>
        <Show when={enPanne()}>
          {(r) => (
            <p role="alert">
              {t("replyUnavailable")}{" "}
              <button type="button" onClick={() => r().recharger()}>
                {t("retry")}
              </button>
            </p>
          )}
        </Show>
        <Show when={obstacle()}>
          {(message) => <p role="alert">{message()}</p>}
        </Show>
        <button
          class={styles.envoyer}
          type="button"
          disabled={!prete() || (!id && !texte().trim())}
          onClick={envoyer}
        >
          {t(sansObjet() ? "sendWithoutSubject" : "send")}
        </button>
      </Show>
    </section>
  );
}
