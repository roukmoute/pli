import { createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import {
  adresseValide,
  type Contact,
  ecrireAdresse,
  lireAdresses,
} from "../sync/adresses";
import type { ChampAdresses, Destinataires } from "../sync/brouillons-api";
import { inserer, retirer } from "../sync/destinataires";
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
 * retire. Une adresse déjà présente dans la lettre est signalée, pas ajoutée.
 */
export function ChampDestinataires(props: {
  champ: ChampAdresses;
  destinataires: Destinataires;
  changer: (destinataires: Destinataires) => void;
  /** Reçoit le focus à l’ouverture de la rédaction. */
  premier?: boolean;
}) {
  const id = createUniqueId();
  const [corrigee, montrer] = createSignal<number>();
  const [doublons, signaler] = createSignal<Contact[]>([]);
  let saisie!: HTMLInputElement;
  // Rang de l’étiquette en correction, lu sans attendre le signal.
  let enCours: number | undefined;
  const libelle = () => t(LIBELLES[props.champ]);

  onSettled(() => {
    if (props.premier) saisie.focus();
  });

  function placer(base: Destinataires, rang: number, contacts: Contact[]) {
    const issue = inserer(base, props.champ, rang, contacts);
    signaler(issue.doublons);
    props.changer(issue.destinataires);
  }
  function valider() {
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
          onKeyDown={(e) => {
            if (["Enter", ",", ";"].includes(e.key)) {
              e.preventDefault();
              valider();
            }
          }}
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
