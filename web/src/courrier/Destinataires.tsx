import type { JSX } from "@solidjs/web";
import {
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { t } from "../i18n";
import {
  adresseValide,
  type Contact,
  ecrireAdresse,
  lireAdresses,
} from "../sync/adresses";
import type { ChampAdresses, Destinataires } from "../sync/brouillons-api";
import { inserer, presentes, retirer } from "../sync/destinataires";
import {
  cherchable,
  deplacer,
  type Suggestion,
  suggerer,
} from "../sync/suggestions";
import styles from "./redaction.module.css";

const LIBELLES = { to: "to", cc: "cc", bcc: "bcc" } as const;

// Saisie d’une étiquette à corriger : Entrée valide, Échap renonce.
function Correction(props: {
  contact: Contact;
  terminer: (texte: string) => void;
  renoncer: () => void;
}) {
  let champ!: HTMLInputElement;
  onSettled(() => {
    champ.value = ecrireAdresse(props.contact);
    champ.focus();
    champ.select();
  });
  return (
    <input
      ref={champ}
      type="text"
      class={styles.correction}
      aria-label={`${t("fixRecipient")} ${props.contact.address}`}
      autocomplete="off"
      spellcheck="false"
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          props.terminer(champ.value);
        }
        if (e.key === "Escape") {
          e.preventDefault();
          props.renoncer();
        }
      }}
      onBlur={() => props.terminer(champ.value)}
    />
  );
}

/**
 * Champ À, Cc ou Cci. Chaque destinataire est une étiquette que l’on corrige ou
 * retire. Une adresse déjà présente dans la lettre est signalée, pas ajoutée. La
 * saisie propose les destinataires déjà acceptés par le relais pour ce compte :
 * les flèches en surlignent un, Entrée le reprend, Échap ferme la liste.
 */
export function ChampDestinataires(props: {
  champ: ChampAdresses;
  destinataires: Destinataires;
  changer: (destinataires: Destinataires) => void;
  /** Reçoit le focus à l’ouverture de la rédaction. */
  premier?: boolean;
  /** Commande au bout de la ligne, comme « Cc/Cci » au bout de « À ». */
  apres?: JSX.Element;
}) {
  const id = createUniqueId();
  const liste = createUniqueId();
  const [corrigee, montrer] = createSignal<number>();
  const [doublons, signaler] = createSignal<Contact[]>([]);
  const [suggestions, proposer] = createSignal<Suggestion[]>([]);
  const [surlignee, surligner] = createSignal<number>();
  let saisie!: HTMLInputElement;
  // Rang de l’étiquette en correction, lu sans attendre le signal.
  let enCours: number | undefined;
  // Suggestions proposées et rang surligné, lus sans attendre les signaux.
  let proposees: Suggestion[] = [];
  let rangSurligne: number | undefined;
  let demande: AbortController | undefined;
  const libelle = () => t(LIBELLES[props.champ]);

  onSettled(() => {
    if (props.premier) saisie.focus();
  });
  onCleanup(() => demande?.abort());

  function proposerDepuis(suivantes: Suggestion[], rang?: number) {
    proposees = suivantes;
    rangSurligne = rang;
    proposer(suivantes);
    surligner(rang);
  }
  function fermer() {
    demande?.abort();
    demande = undefined;
    proposerDepuis([]);
  }
  // Chaque frappe remplace la demande précédente. Une adresse déjà dans la lettre
  // n’est pas proposée ; une demande en échec ne propose rien.
  function chercher() {
    fermer();
    const requete = cherchable(saisie.value);
    if (!requete) return;
    const controle = new AbortController();
    demande = controle;
    suggerer(requete, controle.signal).then(
      (trouvees) => {
        if (demande !== controle) return;
        const deja = presentes(props.destinataires);
        proposerDepuis(
          trouvees.filter((s) => !deja.has(s.adresse.toLowerCase())),
        );
      },
      () => undefined,
    );
  }
  function choisir(suggestion: Suggestion) {
    fermer();
    saisie.value = "";
    placer(props.destinataires, props.destinataires[props.champ].length, [
      { address: suggestion.adresse, name: suggestion.nom },
    ]);
  }
  function clavier(e: KeyboardEvent) {
    const sens = { ArrowDown: 1, ArrowUp: -1 }[e.key] as 1 | -1 | undefined;
    if (sens && proposees.length) {
      e.preventDefault();
      proposerDepuis(proposees, deplacer(rangSurligne, proposees.length, sens));
    } else if (e.key === "Escape") {
      if (proposees.length) e.preventDefault();
      fermer();
    } else if (e.key === "Enter" && rangSurligne !== undefined) {
      e.preventDefault();
      choisir(proposees[rangSurligne]);
    } else if (["Enter", ",", ";"].includes(e.key)) {
      e.preventDefault();
      valider();
    }
  }

  function placer(base: Destinataires, rang: number, contacts: Contact[]) {
    const issue = inserer(base, props.champ, rang, contacts);
    signaler(issue.doublons);
    props.changer(issue.destinataires);
  }
  function valider() {
    fermer();
    const contacts = lireAdresses(saisie.value);
    saisie.value = "";
    if (contacts.length)
      placer(
        props.destinataires,
        props.destinataires[props.champ].length,
        contacts,
      );
  }
  function corriger(rang?: number) {
    enCours = rang;
    montrer(rang);
  }
  function terminer(rang: number, contact: Contact, texte: string) {
    // La perte du focus suit la validation : elle ne la rejoue pas.
    if (enCours !== rang) return;
    corriger();
    saisie.focus();
    // Sans changement, l’étiquette reste telle quelle.
    if (texte !== ecrireAdresse(contact))
      placer(
        retirer(props.destinataires, props.champ, rang),
        rang,
        lireAdresses(texte),
      );
  }

  return (
    <div class={styles.champ}>
      <label for={id}>{libelle()}</label>
      {/* La commande de fin de ligne suit la saisie dans l’ordre du clavier. */}
      <div class={styles.etiquettes}>
        <ul aria-label={`${t("recipients")} ${libelle()}`}>
          <For each={props.destinataires[props.champ]} keyed={false}>
            {(contact, rang) => (
              <li>
                <Show
                  when={corrigee() === rang}
                  fallback={
                    <span
                      class={styles.etiquette}
                      data-invalide={!adresseValide(contact().address)}
                    >
                      <button
                        type="button"
                        class={styles.nom}
                        title={ecrireAdresse(contact())}
                        aria-label={`${t("fixRecipient")} ${contact().address}`}
                        onClick={() => corriger(rang)}
                      >
                        {contact().name || contact().address}
                        <Show when={!adresseValide(contact().address)}>
                          <em>{t("addressToFix")}</em>
                        </Show>
                      </button>
                      <button
                        type="button"
                        class={styles.retrait}
                        aria-label={`${t("removeRecipient")} ${contact().address}`}
                        onClick={() => {
                          signaler([]);
                          props.changer(
                            retirer(props.destinataires, props.champ, rang),
                          );
                          saisie.focus();
                        }}
                      >
                        ×
                      </button>
                    </span>
                  }
                >
                  <Correction
                    contact={contact()}
                    terminer={(texte) => terminer(rang, contact(), texte)}
                    renoncer={() => {
                      corriger();
                      saisie.focus();
                    }}
                  />
                </Show>
              </li>
            )}
          </For>
        </ul>
        <input
          ref={saisie}
          id={id}
          type="text"
          inputmode="email"
          autocomplete="off"
          spellcheck="false"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={liste}
          aria-expanded={suggestions().length ? "true" : "false"}
          aria-activedescendant={
            surlignee() === undefined ? undefined : `${liste}-${surlignee()}`
          }
          onInput={chercher}
          onKeyDown={clavier}
          onBlur={valider}
          onPaste={(e) => {
            const colle = e.clipboardData
              ? e.clipboardData.getData("text")
              : "";
            // Un collage sans adresse complète une saisie en cours.
            if (!colle.includes("@")) return;
            e.preventDefault();
            saisie.value += colle;
            valider();
          }}
        />
      </div>
      {props.apres}
      <div class={styles.suggestions}>
        <div
          id={liste}
          role="listbox"
          aria-label={`${t("recipientSuggestions")} ${libelle()}`}
          hidden={!suggestions().length}
        >
          <For each={suggestions()}>
            {(suggestion, rang) => (
              // Le champ garde le focus et désigne l’option surlignée : il porte le clavier.
              // biome-ignore lint/a11y/useFocusableInteractive: le champ garde le focus
              // biome-ignore lint/a11y/useKeyWithClickEvents: le champ porte le clavier
              <div
                id={`${liste}-${rang()}`}
                role="option"
                aria-selected={surlignee() === rang() ? "true" : "false"}
                // Le clic reprend la suggestion sans retirer le focus au champ.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choisir(suggestion)}
              >
                <span>{suggestion.nom || suggestion.adresse}</span>
                <Show when={suggestion.nom}>
                  <span class={styles.adresseSuggeree}>
                    {suggestion.adresse}
                  </span>
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
      <p role="status" class={styles.doublons}>
        {doublons().length
          ? `${t("alreadyRecipient")} ${doublons()
              .map((contact) => contact.address)
              .join(", ")}`
          : ""}
      </p>
    </div>
  );
}
