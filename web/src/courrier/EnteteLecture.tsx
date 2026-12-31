import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { adresseValide } from "../sync/adresses";
import type { Entete, Lectures } from "../sync/lecture";
import { lienCompte } from "../sync/onglet";
import layout from "./courrier.module.css";
import styles from "./lecture.module.css";
import { BandeauProtection, Insigne } from "./Protection";

function nom(m: Entete) {
  return m.nom || m.adresse || t("unknownSender");
}

// Une seule pastille par adresse. Le nom de l’expéditeur prime sur celui
// qui figure dans les destinataires des autres lettres du fil.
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
  return [...noms.values()];
}

const visibles = 4;

export function TitreFil(props: {
  objet: string;
  messages: Entete[];
  cache?: Lectures;
}) {
  const noms = createMemo(() => participants(props.messages));
  const liste = () => noms().join(", ");
  return (
    <>
      <Show when={props.cache}>
        {(cache) => (
          <BandeauProtection cache={cache()} messages={props.messages} />
        )}
      </Show>
      <Show when={noms().length}>
        <div class={styles.participants} title={liste()} aria-hidden="true">
          <For each={noms().slice(0, visibles)}>
            {(personne) => <Avatar nom={personne} />}
          </For>
          <Show when={noms().length > visibles}>
            <span>+{noms().length - visibles}</span>
          </Show>
        </div>
        <p class={layout.sr}>
          <span>{t("participants")} </span>
          {liste()}
        </p>
      </Show>
      <h1>{props.objet || t("noSubject")}</h1>
    </>
  );
}

export function lienPersonne(adresse?: string | null) {
  if (adresse && adresseValide(adresse))
    return `${lienCompte("/correspondant", "boite")}#${encodeURIComponent(adresse)}`;
}

function Personne(props: {
  adresse?: string | null;
  nom?: string | null;
  fil?: string;
  portrait?: boolean;
  children: JSX.Element;
}) {
  const cible = () => lienPersonne(props.adresse);
  return (
    <Show when={cible()} fallback={props.children}>
      {(lien) => (
        <a
          class={styles.contact}
          href={lien()}
          state={JSON.stringify({ nom: props.nom, fil: props.fil })}
          tabindex={props.portrait ? -1 : undefined}
        >
          {props.children}
        </a>
      )}
    </Show>
  );
}

export function Auteur(props: {
  message: Entete;
  fil?: string;
  cache?: Lectures;
}) {
  const m = () => props.message;
  return (
    <>
      <span aria-hidden="true" class={styles.portrait}>
        <Personne adresse={m().adresse} nom={m().nom} fil={props.fil} portrait>
          <Avatar nom={nom(m())} src={m().photo} />
        </Personne>
        <Show when={props.cache}>
          {(cache) => <Insigne cache={cache()} id={m().id} />}
        </Show>
      </span>
      <span class={styles.identite} id={`auteur-${m().id}`}>
        <Personne adresse={m().adresse} nom={m().nom} fil={props.fil}>
          <strong>{nom(m())}</strong>
          <Show when={m().adresse && m().adresse !== nom(m())}>
            {` <${m().adresse}>`}
          </Show>
        </Personne>
        <For each={["to", "cc"] as const}>
          {(champ) => (
            <Show when={m().destinataires[champ]?.length}>
              <span class={styles.destinataires}>
                {t(champ)}{" "}
                <For each={m().destinataires[champ]}>
                  {(c, i) => (
                    <>
                      {i() ? ", " : ""}
                      <Personne
                        adresse={c.address}
                        nom={c.name}
                        fil={props.fil}
                      >
                        {c.name ? `${c.name} <${c.address}>` : c.address}
                      </Personne>
                    </>
                  )}
                </For>
              </span>
            </Show>
          )}
        </For>
      </span>
    </>
  );
}
