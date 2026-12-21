import { createMemo, For, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import type { Entete } from "../sync/lecture";
import layout from "./courrier.module.css";
import styles from "./lecture.module.css";

export function nom(m: Entete) {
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

export function TitreFil(props: { objet: string; messages: Entete[] }) {
  const noms = createMemo(() => participants(props.messages));
  const liste = () => noms().join(", ");
  return (
    <>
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

export function Auteur(props: { message: Entete }) {
  const m = () => props.message;
  const adresses = (champ: "to" | "cc") =>
    (m().destinataires[champ] || [])
      .map((c) => (c.name ? `${c.name} <${c.address}>` : c.address))
      .join(", ");
  return (
    <>
      <span aria-hidden="true">
        <Avatar nom={nom(m())} />
      </span>
      <span class={styles.identite}>
        <strong>{nom(m())}</strong>
        <span id={`adresses-${m().id}`}>
          <Show when={m().adresse && m().adresse !== nom(m())}>
            {` <${m().adresse}>`}
          </Show>
          <For each={["to", "cc"] as const}>
            {(champ) => (
              <Show when={adresses(champ)}>
                {(liste) => (
                  <span class={styles.destinataires}>
                    {t(champ)} {liste()}
                  </span>
                )}
              </Show>
            )}
          </For>
        </span>
      </span>
    </>
  );
}
