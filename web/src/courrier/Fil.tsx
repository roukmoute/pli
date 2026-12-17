import { useLocation, useNavigate, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import { clavier } from "../clavier/raccourcis";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import type { Courrier, Vue } from "../sync";
import type { GenreReponse } from "../sync/brouillons-api";
import type { Entete, Lectures } from "../sync/lecture";
import { lienCompte, ouvrirDansBoite } from "../sync/onglet";
import { vueDuChemin } from "../sync/piles";
import {
  auRepos,
  lectureAuClavier,
  reseauContraint,
} from "../sync/prechargement";
import type { Redaction, Redactions } from "../sync/redaction";
import { avancer } from "../sync/serie";
import { CommandesDepart } from "./Commandes";
import layout from "./courrier.module.css";
import type { Curseur } from "./curseur";
import styles from "./lecture.module.css";
import { Message } from "./Message";
import { ActionsMessage, type DemandeLettre } from "./Original";
import { CommandesPile } from "./Piles";
import { ExclusionRecyclage } from "./Recyclage";
import { CommandeReponse, ReponseRapide } from "./Reponse";
import { cheminLettre } from "./suivi";

const date = formateur({
  dateStyle: "medium",
  timeStyle: "short",
});
// Gestes qui écrivent à partir de la lettre active du fil.
const reponses = [
  ["reply", "repondre", "reply"],
  ["replyAll", "repondre", "reply-all"],
  ["forward", "transferer", "forward"],
] as const;
function nom(m: Entete) {
  return m.nom || m.adresse || t("unknownSender");
}
// Vue de la Corbeille qui contient la lettre, si elle a été jetée.
function corbeille(m?: Entete): Vue | undefined {
  return m?.dossier_corbeille ? `dossier/${m.dossier_corbeille}` : undefined;
}
// Lettres du fil telles qu’elles se lisent depuis la vue d’origine, et la lettre choisie.
function conversationDe(
  fil: Entete[],
  jetees: readonly string[],
  id: string | undefined,
  origine: Vue,
) {
  const lettres = fil.filter((m) => !jetees.includes(m.id));
  // Une lettre jetée se lit dans sa Corbeille, avec les commandes de celle-ci.
  const jetee = corbeille(lettres.find((m) => m.id === id));
  const vue = jetee ? jetee : origine;
  // Ailleurs que dans sa Corbeille, le fil se lit sans ses lettres jetées.
  const enCorbeille = lettres.some((m) => corbeille(m) === vue);
  const messages = lettres.filter((m) =>
    enCorbeille ? corbeille(m) === vue : !corbeille(m),
  );
  const dernier = messages.at(-1);
  if (!dernier) return;
  const selection = id || dernier.id;
  if (!messages.some((m) => m.id === selection)) return;
  return { messages, dernier, selection, vue, enCorbeille };
}
// Une lettre part seule d’un fil qui en montre d’autres, hors de la Corbeille. Celle à
// laquelle on répond reste tant que sa réponse rapide est ouverte.
function jetable(
  lecture: { messages: Entete[]; enCorbeille: boolean },
  lettre: string,
  reponse: string | undefined,
) {
  return (
    lecture.messages.length > 1 && !lecture.enCorbeille && reponse !== lettre
  );
}
// Lettre qui prend la place de celle qui part : la suivante, ou la précédente au bout du fil.
function voisineDe(messages: Entete[], lettre: string) {
  const rang = messages.findIndex((m) => m.id === lettre);
  return messages[rang + 1] || messages[rang - 1];
}
// Lettre qu’on lit au clavier : celle dont l’en-tête a pris le focus, sinon celle
// que le fil montre. Au repos, le corps de sa voisine rejoint le cache ; changer de
// lettre, de fil ou de dossier abandonne ce préchargement.
function prechargerVoisine(
  lectures: Lectures,
  conversation: () => { messages: Entete[]; selection: string } | undefined,
  focalisee: () => string | undefined,
) {
  const aPrecharger = () => {
    const c = conversation();
    if (!c || !lectureAuClavier() || reseauContraint()) return;
    const focus = c.messages.find((m) => m.id === focalisee());
    const voisine = voisineDe(c.messages, focus ? focus.id : c.selection);
    if (voisine) return voisine.id;
  };
  createEffect(aPrecharger, (id) => {
    if (!id) return;
    const controleur = new AbortController();
    const annuler = auRepos(() => {
      lectures.precharger(id, controleur.signal).catch(() => {});
    });
    return () => {
      annuler();
      controleur.abort();
    };
  });
}
// Réponse que l’historique de l’onglet rouvre sous sa lettre, dans ce fil et cette
// boîte. Celle que la rédaction complète tient déjà y reste.
function reponseRestauree(
  redactions: Redactions,
  fil: string,
  compte: Courrier["compte"],
): { message: string; redaction: Redaction } | undefined {
  const position = window.history.state?.reponsePli;
  if (position?.fil !== fil || position.compte !== compte) return;
  const redaction = redactions.ouvrir(position.id);
  if (!redaction.enGrand()) return { message: position.message, redaction };
}
// Un transfert attend ses destinataires dans la rédaction complète, comme une
// réponse que celle-ci tient déjà.
function pourRedactionComplete(genre: GenreReponse, redaction: Redaction) {
  return genre === "forward" || genre === "forward-eml" || redaction.enGrand();
}
function participants(messages: Entete[]) {
  const noms = new Map<string, string>();
  for (const m of messages) {
    if (m.adresse) noms.set(m.adresse, nom(m));
    for (const c of [
      ...(m.destinataires.to || []),
      ...(m.destinataires.cc || []),
    ])
      if (!noms.has(c.address)) noms.set(c.address, c.name || c.address);
  }
  return [...noms.values()].join(", ");
}
function Carte(props: {
  message: Entete;
  fil: string;
  active: boolean;
  cible?: string;
  transferer: () => void;
  brouillonTransfert?: string;
  cache: Lectures;
  /** Commandes de la lettre propres à ce fil, dans son menu Plus. */
  actions?: JSX.Element;
  /** Réponse rapide en cours pour cette lettre. */
  children?: JSX.Element;
  /** L’en-tête de la lettre prend le focus. */
  surFocus: () => void;
  /** Demande d’affichage venue de la barre du fil. */
  demande?: () => DemandeLettre | undefined;
}) {
  const lieu = useLocation<{ retour: string }>();
  let carte!: HTMLElement;
  const [choix, basculer] = createSignal<boolean>();
  const ouverte = () => choix() ?? props.active;
  const chemin = () => cheminLettre(props.fil, props.message.id);
  createEffect(
    () => props.cible,
    (cible) => {
      if (cible !== props.message.id) return;
      basculer(true);
      const zone = carte.closest("main");
      if (!zone) return;
      const bounds = zone.getBoundingClientRect();
      const position = carte.getBoundingClientRect();
      if (position.top < bounds.top || position.top >= bounds.bottom)
        zone.scrollTop += position.top - bounds.top;
    },
  );
  return (
    <article ref={carte} class={styles.carte}>
      <header>
        <button
          type="button"
          class={styles.auteur}
          data-lettre={props.message.id}
          aria-expanded={ouverte() ? "true" : "false"}
          onClick={() => basculer(!ouverte())}
          onFocus={() => props.surFocus()}
          onKeyDown={(e) => {
            // Les flèches passent d’un message du fil à l’autre, sans boucler.
            const sens = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (!sens) return;
            // Seuls les en-têtes de lettres du fil portent data-lettre.
            const entetes = [
              ...document.querySelectorAll<HTMLButtonElement>(
                "button[data-lettre]",
              ),
            ];
            const voisin = entetes[entetes.indexOf(e.currentTarget) + sens];
            if (!voisin) return;
            e.preventDefault();
            voisin.focus();
          }}
        >
          <span aria-hidden="true">
            <Avatar nom={nom(props.message)} />
          </span>
          <strong>{nom(props.message)}</strong>
        </button>
        <a
          class={styles.permalien}
          href={chemin()}
          replace
          noscroll
          state={JSON.stringify(lieu.state)}
        >
          <time datetime={new Date(props.message.date * 1000).toISOString()}>
            {date().format(props.message.date * 1000)}
          </time>
        </a>
      </header>
      <Show when={ouverte()}>
        <Message message={props.message} fil={props.fil} cache={props.cache} />
      </Show>
      <ActionsMessage
        message={props.message}
        fil={props.fil}
        cache={props.cache}
        transferer={props.transferer}
        brouillon={props.brouillonTransfert}
        demande={props.demande}
      >
        {props.actions}
      </ActionsMessage>
      {props.children}
    </article>
  );
}

// Commande de réponse : la lettre visée, ou celle qui porte déjà un brouillon de ce genre.
function CommandeDuFil(props: {
  reponse: (typeof reponses)[number];
  courant: { messages: Entete[]; dernier: Entete };
  /** Lettre que l’adresse du fil désigne. */
  id?: string;
  brouillon: (m: Entete, genre: GenreReponse) => string | undefined;
  ecrire: (genre: GenreReponse, m: Entete) => void;
}) {
  const [cle, icone, genre] = props.reponse;
  const brouillon = props.brouillon;
  const cible = createMemo(() => {
    const { messages, dernier } = props.courant;
    if (props.id) return messages.find((m) => m.id === props.id) ?? dernier;
    return messages.filter((m) => brouillon(m, genre)).at(-1) ?? dernier;
  });
  const ouvrir = () => props.ecrire(genre, cible());
  // R répond, comme un clic sur Répondre.
  if (cle === "reply") onSettled(() => clavier.lier("repondre", ouvrir));
  return (
    <CommandeReponse
      libelle={cle}
      icone={icone}
      brouillon={brouillon(cible(), genre)}
      touche={cle === "reply" ? "R" : undefined}
      ouvrir={ouvrir}
    />
  );
}

function Pile(props: {
  fil: string;
  id?: string;
  cache: Lectures;
  courrier: Courrier;
  /** Vue d’où le fil a été ouvert : ses commandes y prennent leurs lettres. */
  origine: Vue;
  /** Adresse qui signe les réponses. */
  identite: string;
  /** Après une commande qui retire le fil de sa liste. */
  quitter: () => void;
  /** Autre boîte de la session qui lit ce fil, contrôlée par le serveur. */
  chercherAilleurs?: (fil: string) => Promise<number | undefined>;
}) {
  const entree = props.cache.fil(props.fil);
  const naviguer = useNavigate();
  const lieu = useLocation<{ retour?: string; origine?: Vue }>();
  // Un lien profond vers un fil absent de cette boîte rétablit la boîte de la session
  // qui le lit. Sinon, le fil reste indisponible.
  createEffect(
    () => {
      const etat = entree.etat();
      return (
        !lieu.state?.retour &&
        etat.statut === "pret" &&
        etat.valeur.length === 0
      );
    },
    (absent) => {
      if (!absent || !props.chercherAilleurs) return;
      void props.chercherAilleurs(props.fil).then((boite) => {
        if (boite) ouvrirDansBoite(boite, location.pathname);
      });
    },
  );
  const redactions = props.courrier.redactions;
  let pile!: HTMLDivElement;
  // Lettres mises dans la Corbeille depuis ce fil : elles le quittent dès le geste.
  const [jetees, jeter] = createSignal<readonly string[]>([]);
  const [refus, refuser] = createSignal(false);
  const [locales, actualiserLocales] = createSignal(
    redactions.reponsesLocales(),
  );
  const [reponse, montrer] = createSignal(
    reponseRestauree(redactions, props.fil, props.courrier.compte),
  );
  // L’entrée d’historique retient uniquement la rédaction ouverte dans cet onglet.
  createEffect(
    () => {
      const r = reponse();
      return (
        r?.redaction.etat() === "pret" && {
          compte: props.courrier.compte,
          fil: props.fil,
          message: r.message,
          id: r.redaction.id,
        }
      );
    },
    (repere) => {
      if (repere)
        window.history.replaceState(
          { ...window.history.state, reponsePli: repere },
          "",
        );
    },
  );
  function oublierPosition(adresse?: string) {
    const { reponsePli: _ancienne, ...reste } = window.history.state ?? {};
    window.history.replaceState(reste, "", adresse);
  }
  function fermer() {
    oublierPosition();
    montrer(undefined);
    actualiserLocales(redactions.reponsesLocales());
    void entree
      .recharger()
      .then(() => actualiserLocales(redactions.reponsesLocales()));
  }
  const brouillon = (m: Entete, genre: GenreReponse) =>
    locales().get(m.id)?.[genre] ?? m.brouillons?.[genre];
  // La rédaction complète reviendra à cette lettre, dans ce fil. L’entrée du fil
  // la désigne désormais : le retour l’ouvre même si l’adresse ne la nommait pas.
  function agrandir(message: string, redaction: Redaction, curseur?: Curseur) {
    const lettre = cheminLettre(props.fil, message);
    oublierPosition(lettre);
    naviguer(`/ecrire/${redaction.id}`, {
      state: { retour: lettre, curseur },
    });
  }
  // Une réponse s’écrit sous sa lettre, sauf si la rédaction complète la tient
  // déjà. Un transfert attend ses destinataires dans la rédaction complète.
  function ecrire(genre: GenreReponse, m: Entete) {
    const id = brouillon(m, genre);
    const redaction = id
      ? redactions.ouvrir(id)
      : redactions.repondre(m.id, genre);
    if (pourRedactionComplete(genre, redaction)) agrandir(m.id, redaction);
    else montrer({ message: m.id, redaction });
  }
  const conversation = () => {
    const e = entree.etat();
    if (e.statut === "pret")
      return conversationDe(e.valeur, jetees(), props.id, props.origine);
  };
  const [focalisee, focaliser] = createSignal<string>();
  prechargerVoisine(props.cache, conversation, focalisee);
  // Une seule lettre rejoint la Corbeille. Sa voisine prend sa place et le focus.
  // Un refus rend la lettre au fil.
  async function supprimer(lettre: string, messages: Entete[]) {
    refuser(false);
    const voisine = voisineDe(messages, lettre);
    if (props.id === lettre)
      naviguer(cheminLettre(props.fil, voisine.id), {
        replace: true,
        state: lieu.state,
      });
    (
      pile.querySelector(`[data-lettre="${voisine.id}"]`) as HTMLElement
    ).focus();
    jeter((avant) => [...avant, lettre]);
    const refusees = await props.courrier.supprimerLettre(props.fil, lettre);
    if (refusees.includes(lettre)) {
      jeter((avant) => avant.filter((id) => id !== lettre));
      refuser(true);
    }
  }
  onSettled(() => props.cache.consulter(props.fil));
  // Imprimer et En-têtes, depuis Plus, visent la dernière lettre du fil.
  const [demandeLettre, demanderLettre] = createSignal<DemandeLettre>();
  // Marqué non lu, le fil rejoint « Nouveaux » : la lecture rend la liste.
  function nonLu(vue: Vue) {
    void props.courrier
      .obtenirVue(vue)
      .selection.marquer([props.fil], "lu", false);
    props.quitter();
  }
  // Une lettre du fil porte un brouillon de ce genre de réponse.
  const enBrouillon = (
    messages: Entete[],
    [, , genre]: (typeof reponses)[number],
  ) => messages.some((m) => brouillon(m, genre));
  return (
    <Show
      when={conversation()}
      fallback={
        <Show
          when={entree.etat().statut !== "chargement"}
          fallback={<p role="status">{t("threadLoading")}</p>}
        >
          <p role="alert">
            {t("threadUnavailable")}{" "}
            <button type="button" onClick={() => void entree.charger()}>
              {t("retry")}
            </button>
          </p>
        </Show>
      }
    >
      {(courant) => (
        <>
          <h1>{courant().dernier.objet || t("noSubject")}</h1>
          <p class={styles.participants}>
            <span class={layout.sr}>{t("participants")} </span>
            {participants(courant().messages)}
          </p>
          <div class={styles.pile} ref={pile}>
            <For each={courant().messages} keyed={(m) => m.id}>
              {(m) => (
                <Carte
                  message={m()}
                  fil={props.fil}
                  active={courant().selection === m().id}
                  cible={props.id}
                  surFocus={() => focaliser(m().id)}
                  transferer={() => ecrire("forward-eml", m())}
                  brouillonTransfert={brouillon(m(), "forward-eml")}
                  cache={props.cache}
                  demande={demandeLettre}
                  actions={
                    <Show when={jetable(courant(), m().id, reponse()?.message)}>
                      <button
                        type="button"
                        onClick={() =>
                          void supprimer(m().id, courant().messages)
                        }
                      >
                        {t("trashThisMessage")}
                      </button>
                    </Show>
                  }
                >
                  <Show when={reponse()?.message === m().id && reponse()} keyed>
                    {(enCours) => (
                      <ReponseRapide
                        redaction={enCours.redaction}
                        identite={props.identite}
                        reglages={props.courrier.reglages}
                        agrandir={(curseur) =>
                          agrandir(enCours.message, enCours.redaction, curseur)
                        }
                        fermee={fermer}
                      />
                    )}
                  </Show>
                </Carte>
              )}
            </For>
          </div>
          <Show when={refus()}>
            <p role="alert">{t("trashMessageFailed")}</p>
          </Show>
          {/* Comme chez HEY, une barre compacte : Répondre, les piles, Archiver et Plus. */}
          <div class={styles.actions}>
            {/* Une réponse à la fois : ses commandes reviennent à sa fermeture. */}
            <Show when={!reponse()}>
              {/* Une réponse en brouillon reste en vue ; les autres passent dans Plus. */}
              <For each={reponses}>
                {(r) => (
                  <Show
                    when={
                      r === reponses[0] || enBrouillon(courant().messages, r)
                    }
                  >
                    <CommandeDuFil
                      reponse={r}
                      courant={courant()}
                      id={props.id}
                      brouillon={brouillon}
                      ecrire={ecrire}
                    />
                  </Show>
                )}
              </For>
            </Show>
            <CommandesPile
              courrier={props.courrier}
              fil={props.fil}
              vue={courant().vue}
              marque={courant().dernier.pile}
            />
            <CommandesDepart
              courrier={props.courrier}
              vue={courant().vue}
              cibles={() => [props.fil]}
              portee={courant().messages.length === 1 ? "message" : "fil"}
              apres={props.quitter}
              compacte
              avant={
                <>
                  <Show when={!reponse()}>
                    <For each={reponses.slice(1)}>
                      {(r) => (
                        <Show when={!enBrouillon(courant().messages, r)}>
                          <CommandeDuFil
                            reponse={r}
                            courant={courant()}
                            id={props.id}
                            brouillon={brouillon}
                            ecrire={ecrire}
                          />
                        </Show>
                      )}
                    </For>
                  </Show>
                  <button type="button" onClick={() => nonLu(courant().vue)}>
                    {t("markUnread")}
                  </button>
                  <ExclusionRecyclage fil={props.fil} />
                  <For each={["papier", "entetes"] as const}>
                    {(action) => (
                      <button
                        type="button"
                        onClick={() =>
                          demanderLettre({ id: courant().dernier.id, action })
                        }
                      >
                        {t(action === "papier" ? "printMessage" : "rawHeaders")}
                      </button>
                    )}
                  </For>
                  <a
                    href={lienCompte(
                      `/api/v1/messages/${encodeURIComponent(courant().dernier.id)}/eml`,
                    )}
                    download="message.eml"
                  >
                    {t("originalFile")}
                  </a>
                </>
              }
            />
          </div>
        </>
      )}
    </Show>
  );
}
export default function EcranFil(props: {
  courrier: Courrier;
  /** Adresse qui signe les réponses. */
  identite: string;
  chercherAilleurs?: (fil: string) => Promise<number | undefined>;
}) {
  const params = useParams<{ fil: string; id?: string }>();
  const lieu = useLocation<{ retour: string; origine?: Vue }>();
  const naviguer = useNavigate();
  // Chemin de la liste d’où le fil a été ouvert. Absent après une arrivée directe.
  const liste = () => lieu.state?.retour;
  function retour() {
    if (liste()) naviguer(-1);
    else naviguer("/reception", { replace: true });
  }
  // Échap, hors des champs et des surimpressions, revient à la liste.
  onSettled(() => clavier.lier("retour", retour));
  // Les commandes prennent les lettres du fil dans cette vue.
  const origine = () =>
    lieu.state?.origine ?? vueDuChemin(liste() || "/reception");
  // Le fil a quitté sa liste. En lecture en série, le fil suivant s’ouvre.
  // Sinon la liste reprend sur la ligne voisine.
  function quitter(fil: string) {
    const entree = props.courrier.obtenirVue(origine());
    const suivant = props.courrier.lectureEnSerie
      ? avancer(entree, fil)
      : undefined;
    if (suivant)
      naviguer(`/fil/${encodeURIComponent(suivant)}`, {
        replace: true,
        state: lieu.state,
      });
    else retour();
  }
  return (
    <main class={layout.defilement}>
      <div class={styles.colonne}>
        <button
          class={styles.retour}
          type="button"
          aria-keyshortcuts="Escape"
          onClick={retour}
        >
          <span aria-hidden="true">←</span> {t("back")}
        </button>
        <Show when={params.fil} keyed>
          {(fil) => (
            <Pile
              fil={fil}
              id={params.id}
              cache={props.courrier.lectures}
              courrier={props.courrier}
              origine={origine()}
              identite={props.identite}
              quitter={() => quitter(fil)}
              chercherAilleurs={props.chercherAilleurs}
            />
          )}
        </Show>
      </div>
    </main>
  );
}
