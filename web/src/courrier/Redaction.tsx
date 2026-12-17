import { useLocation, useNavigate } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import { EnBulle } from "../components/Bulles";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import { Icone } from "../icons/Icone";
import type { Trousseau } from "../pgp/trousseau";
import type { Courrier } from "../sync";
import { acceptee } from "../sync/envoi";
import type { Identite, ReglagesRedaction } from "../sync/identites";
import { creerKdrive } from "../sync/kdrive";
import { creerModeles } from "../sync/modeles";
import type { Redaction } from "../sync/redaction";
import { creerPlacesBarre, FournirPlaces, MenuOptions } from "./BarreRedaction";
import { CorpsRedaction } from "./Corps";
import layout from "./courrier.module.css";
import type { Curseur } from "./curseur";
import { ChampDestinataires } from "./Destinataires";
import type { Inserer } from "./Editeur";
import { CompteARebours, Echeance, EtatEnvoi } from "./Envoi";
import { LigneExpediteur } from "./Expediteur";
import { creerFermeture } from "./Fermeture";
import { InsererLien } from "./Liens";
import { ModelesRedaction } from "./Modeles";
import { PiecesJointes } from "./Pieces";
import styles from "./redaction.module.css";
import { CommandeScellee } from "./Scellement";
import {
  cheminLettre,
  ecouterEnregistrement,
  erreurEnregistrement,
} from "./suivi";
import { ecrireOctets } from "./taille";

function Formulaire(props: {
  redaction: Redaction;
  /** Adresse de la boîte, tant que ses identités ne sont pas lues. */
  identite: string;
  identites: readonly Identite[];
  /** Clés OpenPGP de la boîte, pour signer ou chiffrer la lettre. */
  trousseau?: Trousseau;
  /** Passage de la réponse agrandie : le corps le reprend, à la place du champ À. */
  curseur?: Curseur;
  /** Ctrl ou Cmd + Entrée envoie, si le réglage de la boîte le permet. */
  raccourci: boolean;
  enregistrer: () => void;
  supprimer: () => void;
}) {
  const redaction = props.redaction;
  const [depot, survoler] = createSignal(false);
  let objet!: HTMLInputElement;
  // Modèles du compte, et de quoi en insérer un dans le corps affiché : l’éditeur mis en
  // forme ne la donne qu’une fois chargé.
  const modeles = creerModeles();
  const [inserer, recevoirInserer] = createSignal<Inserer>();
  // kDrive se lit une fois la rédaction affichée ; s’il ne répond pas, sa commande manque.
  const kdrive = creerKdrive();
  onSettled(() => {
    kdrive.charger().catch(() => {});
  });
  // Seuls des fichiers se déposent ici : un texte glissé garde son comportement.
  function fichiersDe(e: DragEvent) {
    const glisses = e.dataTransfer;
    if (!glisses) return undefined;
    return glisses.types.includes("Files") ? glisses.files : undefined;
  }
  // Les champs reprennent le brouillon une fois, puis suivent la saisie.
  onSettled(() => {
    objet.value = redaction.contenu().objet;
  });
  // Places de la barre d’envoi, prêtes avant les commandes qui s’y montrent.
  const places = creerPlacesBarre();
  // Comme chez HEY, « A » montre ou cache la mise en forme du corps.
  const [miseEnForme, montrerMiseEnForme] = createSignal(false);
  // Cc et Cci attendent « Cc/Cci », sauf s’ils portent déjà des adresses.
  const [copies, montrerCopies] = createSignal(false);
  const avecCopies = () => {
    const { cc, bcc } = redaction.contenu().destinataires;
    return copies() || cc.length > 0 || bcc.length > 0;
  };
  return (
    <FournirPlaces places={places}>
      <form
        class={styles.formulaire}
        data-depot={depot()}
        onSubmit={(e) => e.preventDefault()}
        onDragOver={(e) => {
          if (!fichiersDe(e)) return;
          e.preventDefault();
          survoler(true);
        }}
        onDragLeave={() => survoler(false)}
        onDrop={(e) => {
          const fichiers = fichiersDe(e);
          if (!fichiers) return;
          e.preventDefault();
          survoler(false);
          redaction.joindre(fichiers);
        }}
      >
        <Show when={depot()}>
          <p class={styles.depot}>{t("dropFiles")}</p>
        </Show>
        <LigneExpediteur
          class={styles.expediteur}
          redaction={redaction}
          identites={props.identites}
          adresse={props.identite}
        />
        <ChampDestinataires
          champ="to"
          premier={!props.curseur}
          destinataires={redaction.contenu().destinataires}
          changer={(destinataires) => redaction.modifier({ destinataires })}
          apres={
            <Show when={!avecCopies()}>
              <button
                type="button"
                class={styles.copies}
                onClick={() => montrerCopies(true)}
              >
                {t("ccBcc")}
              </button>
            </Show>
          }
        />
        <Show when={avecCopies()}>
          <ChampDestinataires
            champ="cc"
            premier={copies()}
            destinataires={redaction.contenu().destinataires}
            changer={(destinataires) => redaction.modifier({ destinataires })}
          />
          <ChampDestinataires
            champ="bcc"
            destinataires={redaction.contenu().destinataires}
            changer={(destinataires) => redaction.modifier({ destinataires })}
          />
        </Show>
        <input
          ref={objet}
          type="text"
          class={styles.objet}
          aria-label={t("subject")}
          placeholder={t("subject")}
          onInput={(e) => redaction.modifier({ objet: e.currentTarget.value })}
        />
        <CorpsRedaction
          redaction={redaction}
          curseur={props.curseur}
          inserer={(fonction) => recevoirInserer(() => fonction)}
          outils={miseEnForme}
        />
        <ModelesRedaction
          redaction={redaction}
          modeles={modeles}
          inserer={inserer}
          objet={() => objet}
        />
        <InsererLien inserer={inserer} />
        <Show when={redaction.liens().pieces.length}>
          <ul class={styles.reprises} aria-label={t("forwardedFiles")}>
            <For each={redaction.liens().pieces}>
              {(piece) => (
                <li>
                  <strong>{piece.nom || t("attachment")}</strong>{" "}
                  <span>
                    {piece.mime} · {ecrireOctets(piece.taille)}
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <PiecesJointes
          pieces={redaction.pieces}
          joindre={(fichiers) => redaction.joindre(fichiers)}
          kdrive={kdrive}
        />
        {/* Comme chez HEY, une seule barre : Envoyer et sa flèche, Enregistrer, le
          trombone, les options, puis la corbeille à droite. */}
        <div class={styles.pied} data-barre-envoi>
          <CommandeScellee
            redaction={redaction}
            identite={props.identite}
            trousseau={props.trousseau}
            raccourci={props.raccourci}
          />
          <Bouton
            class={styles.enregistrer}
            onClick={() => props.enregistrer()}
          >
            {t("save")}
          </Bouton>
          {places.joindre}
          <Show when={redaction.contenu().format !== "texte"}>
            <button
              type="button"
              class={styles.icone}
              aria-label={t("formatting")}
              aria-pressed={miseEnForme() ? "true" : "false"}
              onClick={() => montrerMiseEnForme(!miseEnForme())}
            >
              <Icone nom="miseEnForme" libelle={t("formatting")} />
            </button>
          </Show>
          <MenuOptions places={places} />
          <Show when={redaction.existe()}>
            <button
              type="button"
              class={styles.supprimer}
              aria-label={t("deleteDraft")}
              onClick={() => props.supprimer()}
            >
              <Icone nom="corbeille" libelle={t("deleteDraft")} />
            </button>
          </Show>
          <Show when={erreurEnregistrement(redaction.suivi())}>
            {(message) => <p role="alert">{message()}</p>}
          </Show>
        </div>
      </form>
    </FournirPlaces>
  );
}

function curseurRedaction(visible: () => boolean) {
  let reprendreFocus: (() => void) | undefined;
  let auRetour: (() => void) | undefined;
  function memoriser(champ: EventTarget | null) {
    if (champ instanceof HTMLInputElement) {
      if (champ.type !== "text") return;
      const { selectionStart, selectionEnd, selectionDirection } = champ;
      reprendreFocus = () => {
        champ.focus();
        champ.setSelectionRange(selectionStart, selectionEnd);
        champ.selectionDirection = selectionDirection;
      };
    } else if (champ instanceof HTMLElement && champ.isContentEditable) {
      const selection = window.getSelection();
      if (!selection?.anchorNode || !selection.focusNode) {
        reprendreFocus = () => champ.focus();
        return;
      }
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      reprendreFocus = () => {
        champ.focus();
        selection.setBaseAndExtent(
          anchorNode,
          anchorOffset,
          focusNode,
          focusOffset,
        );
      };
    }
  }
  createEffect(visible, (visible) => {
    if (visible && auRetour) {
      const restaurer = auRetour;
      auRetour = undefined;
      queueMicrotask(restaurer);
    }
  });
  return {
    memoriser,
    reduire() {
      memoriser(document.activeElement);
      auRetour = reprendreFocus;
    },
  };
}

function Page(props: {
  redaction: Redaction;
  identite: string;
  reglages: ReglagesRedaction;
  trousseau?: Trousseau;
  visible: boolean;
  reduire: () => void;
  fermer: () => void;
}) {
  const redaction = props.redaction;
  const lieu = useLocation<{ retour?: string; curseur?: Curseur }>();
  // Une réponse agrandie apporte le passage sélectionné sous sa lettre.
  const curseur = lieu.state?.curseur;
  onSettled(() => redaction.envoi.reprendre());
  // Identités et préférences servent à la ligne De et au raccourci d’envoi.
  onSettled(() => void props.reglages.assurer());
  // Tant que cette page existe, même réduite, le fil la rouvre pour ce brouillon.
  onSettled(() => {
    redaction.afficherEnGrand(true);
    return () => redaction.afficherEnGrand(false);
  });
  const naviguer = useNavigate();

  // Lettre d’origine d’une réponse ou d’un transfert, dans son fil.
  function lettreOrigine() {
    const { origine } = redaction.liens();
    return origine?.fil
      ? cheminLettre(origine.fil, origine.message)
      : undefined;
  }
  // Retour à la page d’où la rédaction a été ouverte. Après une arrivée directe,
  // une réponse rejoint son fil sur la lettre d’origine, un autre message la Réception.
  function revenir() {
    if (lieu.state?.retour) return naviguer(-1);
    const lettre = lettreOrigine();
    naviguer(lettre ? lettre : "/reception", { replace: true });
  }
  // Fermée, une réponse rouvre sa lettre d’origine, même reprise depuis un autre fil.
  function quitter() {
    const lettre = lettreOrigine();
    if (!lettre || lieu.state?.retour === lettre) return revenir();
    naviguer(lettre, { replace: true });
  }
  const fermeture = creerFermeture(redaction, () => {
    props.fermer();
    quitter();
  });
  const position = curseurRedaction(() => props.visible);
  // Confiée au serveur, la lettre ne retient plus la page : comme après « Réduire », la
  // rédaction rend la page d’origine, où l’encart suit l’envoi et propose de l’annuler.
  // Programmée, elle garde sous les yeux sa date d’envoi et de quoi l’annuler.
  let phase = untrack(redaction.envoi.etat);
  createEffect(
    () => redaction.envoi.etat(),
    (nouvelle) => {
      const confiee = phase === "preparation" && CONFIEES.includes(nouvelle);
      phase = nouvelle;
      if (!confiee || !props.visible || redaction.envoi.recu()?.fuseau) return;
      position.reduire();
      props.reduire();
      revenir();
    },
  );
  // Le lien reste stable dès la première saisie locale, même hors ligne.
  createEffect(
    () => props.visible && redaction.adressable() && redaction.id,
    (id) => {
      if (id && lieu.pathname !== `/ecrire/${id}`)
        naviguer(`/ecrire/${id}`, {
          replace: true,
          state: lieu.state,
        });
    },
  );
  const enregistrer = () => redaction.enregistrer();
  createEffect(
    () => props.visible,
    (visible) => {
      if (visible) return ecouterEnregistrement(() => void enregistrer());
    },
  );

  return (
    <main
      hidden={!props.visible}
      class={layout.defilement}
      data-redaction
      onFocusOut={(e) => position.memoriser(e.target)}
    >
      <div class={layout.colonne}>
        <header class={styles.enteteRedaction}>
          <h1>{t("compose")}</h1>
          <Show when={redaction.conflit()}>
            <span role="status">{t("draftConflict")}</span>
          </Show>
          <span class={styles.commandesEntete}>
            <button
              type="button"
              class={styles.icone}
              aria-label={t("minimizeCompose")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                position.reduire();
                props.reduire();
                revenir();
              }}
            >
              <Icone nom="chevron" libelle={t("minimizeCompose")} />
            </button>
            <button
              type="button"
              class={styles.icone}
              aria-label={t("closeDialog")}
              onClick={() => fermeture.fermer()}
            >
              <Icone nom="fermer" libelle={t("closeDialog")} />
            </button>
          </span>
        </header>
        <Switch
          fallback={
            <Show when={redaction.edition()} keyed>
              {(_edition) => (
                <Formulaire
                  redaction={redaction}
                  identite={props.identite}
                  identites={props.reglages.identites()}
                  trousseau={props.trousseau}
                  curseur={curseur}
                  raccourci={
                    props.visible &&
                    Boolean(props.reglages.preferences()?.raccourci_envoi)
                  }
                  enregistrer={() => void enregistrer()}
                  supprimer={() => fermeture.supprimer()}
                />
              )}
            </Show>
          }
        >
          <Match when={redaction.envoi.verrouille()}>
            <EtatEnvoi envoi={redaction.envoi} />
          </Match>
          <Match when={redaction.etat() === "chargement"}>
            <p role="status">{t("draftLoading")}</p>
          </Match>
          <Match when={redaction.etat() === "introuvable"}>
            <p role="alert">{t("draftMissing")}</p>
          </Match>
          <Match when={redaction.etat() === "erreur"}>
            <p role="alert">
              {t("draftUnavailable")}{" "}
              <button type="button" onClick={() => redaction.recharger()}>
                {t("retry")}
              </button>
            </p>
          </Match>
        </Switch>
      </div>
      <fermeture.Questions />
    </main>
  );
}

// Phases d’une lettre que le serveur a prise en charge.
const CONFIEES: readonly string[] = [
  "en_attente",
  "tentative",
  "accepte",
  "classe",
];
// Phases que l’encart suit à la place de « Reprendre la rédaction ».
const SUIVIES: readonly string[] = [
  ...CONFIEES,
  "incertain",
  "verification",
  "refuse",
];
const PARTIES: readonly string[] = ["accepte", "classe"];
const A_REVOIR: readonly string[] = ["incertain", "verification", "refuse"];
// Date de remontée d’une lettre envoyée sans réponse.
const dateRemontee = formateur({ dateStyle: "medium", timeStyle: "short" });
/** Durée pendant laquelle l’encart confirme une lettre partie, en millisecondes. */
const CONFIRMATION = 6000;

/**
 * Lettre d’une rédaction réduite, suivie dans l’encart : pendant le délai d’annulation,
 * « Annuler l’envoi » rouvre le brouillon ; partie, elle s’annonce puis s’efface ;
 * refusée ou incertaine, elle se rouvre pour décider.
 */
function SuiviEnvoi(props: {
  redaction: Redaction;
  ouvrir: () => void;
  retirer: () => void;
}) {
  const envoi = props.redaction.envoi;
  const echeance = () =>
    envoi.etat() === "en_attente" ? envoi.recu()?.echeance : undefined;
  // Un destinataire refusé se voit dans la rédaction : la lettre n’est pas « partie ».
  const refus = () =>
    envoi.recu()?.destinataires?.some((r) => !acceptee(r)) ?? false;
  const partie = () => PARTIES.includes(envoi.etat()) && !refus();
  const aRevoir = () =>
    A_REVOIR.includes(envoi.etat()) ||
    (PARTIES.includes(envoi.etat()) && refus());
  // Classée dans Envoyés, la lettre quitte l’encart après quelques secondes.
  createEffect(
    () => envoi.etat() === "classe" && !refus(),
    (classee) => {
      if (!classee) return;
      const minuterie = window.setTimeout(props.retirer, CONFIRMATION);
      return () => window.clearTimeout(minuterie);
    },
  );
  // Annulé à temps, l’envoi rend un brouillon modifiable : la rédaction se rouvre. Le
  // suivi disparaît dès l’annulation, d’où la suite écrite dans le geste même.
  async function annuler() {
    await envoi.annuler();
    if (envoi.etat() === "annule") props.ouvrir();
  }
  return (
    <div class={styles.suiviEnvoi} role="status" data-suivi-envoi>
      <Switch fallback={<p>{t("sendQueued")}</p>}>
        <Match when={echeance()}>
          {(fin) => (
            <>
              <Show
                when={envoi.recu()?.fuseau}
                fallback={<CompteARebours echeance={fin()} />}
              >
                {(fuseau) => (
                  <p>
                    {t("sendScheduledFor")}{" "}
                    <Echeance echeance={fin()} fuseau={fuseau()} />
                  </p>
                )}
              </Show>
              <button type="button" onClick={() => void annuler()}>
                {t("cancelSend")}
              </button>
            </>
          )}
        </Match>
        <Match when={partie()}>
          <p>{t("messageSent")}</p>
          <Show when={envoi.remontee()}>
            {(quand) => (
              <p>
                {t("bubbleUpScheduled")}{" "}
                <time>{dateRemontee().format(quand() * 1000)}</time>
              </p>
            )}
          </Show>
        </Match>
        <Match when={aRevoir()}>
          <p>{t("sendNeedsAttention")}</p>
          <button type="button" onClick={props.ouvrir}>
            {t("openSend")}
          </button>
        </Match>
      </Switch>
    </div>
  );
}

/** La rédaction réduite reste montée : champs, sélection et transferts restent les mêmes. */
export default function EspaceRedaction(props: {
  courrier: Courrier;
  /** Adresse qui signe les messages de cette boîte. */
  identite: string;
}) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  const [reduites, garder] = createSignal<Redaction[]>([]);
  const active = createMemo(() => {
    const route = /^\/ecrire(?:\/([^/]+))?\/?$/.exec(lieu.pathname);
    return route
      ? untrack(() => props.courrier.redactions.ouvrir(route[1]))
      : undefined;
  });
  const pages = () => {
    const r = active();
    return r && !reduites().includes(r) ? [...reduites(), r] : reduites();
  };
  // Réduite, une rédaction dont l’envoi est suivi paraît en bulle, en haut de l’écran ;
  // les autres attendent en bas, prêtes à reprendre.
  const suivie = (r: Redaction) => SUIVIES.includes(r.envoi.etat());
  const enAttente = (envoi: boolean) =>
    reduites().filter((r) => r !== active() && suivie(r) === envoi);
  const ouvrir = (r: Redaction) =>
    naviguer(`/ecrire/${r.id}`, { state: { retour: lieu.pathname } });
  return (
    <>
      <For each={pages()} keyed={(r) => r}>
        {(item) => {
          const r = item();
          return (
            <Page
              redaction={r}
              identite={props.identite}
              reglages={props.courrier.reglages}
              trousseau={props.courrier.trousseau}
              visible={r === active()}
              reduire={() => garder(pages())}
              fermer={() => garder(reduites().filter((autre) => autre !== r))}
            />
          );
        }}
      </For>
      <aside
        class={styles.reduites}
        aria-label={t("resumeCompose")}
        hidden={!enAttente(false).length}
      >
        <For each={enAttente(false)} keyed={(r) => r}>
          {(r) => (
            <button
              type="button"
              class={styles.reprendre}
              onClick={() => ouvrir(r())}
            >
              {t("resumeCompose")} · {r().contenu().objet || t("noSubject")}
            </button>
          )}
        </For>
      </aside>
      <EnBulle>
        <For each={enAttente(true)} keyed={(r) => r}>
          {(r) => (
            <SuiviEnvoi
              redaction={r()}
              ouvrir={() => ouvrir(r())}
              retirer={() => {
                r().fermer();
                garder(reduites().filter((autre) => autre !== r()));
              }}
            />
          )}
        </For>
      </EnBulle>
    </>
  );
}
