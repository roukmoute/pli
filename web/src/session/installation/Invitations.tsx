import { createSignal, For, Show } from "solid-js";
import { Icone } from "../../icons/Icone";
import { request } from "../../sync/api";
import compte from "../boites.module.css";
import styles from "./invitations.module.css";
import { explication, texte } from "./textes";

type Invitation = { adresse: string; expiration: number };
type Lien = { adresse: string; url: string };

export default function Invitations() {
  const [ouvert, ouvrir] = createSignal(false);
  const [attente, lister] = createSignal<Invitation[]>([]);
  const [lien, afficher] = createSignal<Lien>();
  const [copie, confirmer] = createSignal("");
  const [erreur, signaler] = createSignal("");
  const [occupe, attendre] = createSignal(false);
  let requete = false;
  async function actualiser(action?: "POST" | "DELETE", adresse?: string) {
    if (requete) return;
    requete = true;
    attendre(true);
    signaler("");
    confirmer("");
    try {
      if (action) {
        const reponse = await request("/invitations", action, { adresse });
        if (action === "POST" && adresse) {
          const { invitation } = await reponse.json();
          afficher({
            adresse,
            url: `${location.origin}/#invitation=${invitation}`,
          });
        } else if (lien()?.adresse === adresse) afficher(undefined);
      }
      lister(await (await request("/invitations")).json());
    } catch (e) {
      signaler(explication(e));
    } finally {
      requete = false;
      attendre(false);
    }
  }
  async function copier(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      confirmer(texte().copie);
    } catch {
      confirmer(texte().manuel);
    }
  }
  return (
    <section class={styles.carte}>
      <button
        type="button"
        class={compte.ligne}
        aria-expanded={ouvert() ? "true" : "false"}
        disabled={occupe()}
        onClick={() => {
          if (!ouvert()) void actualiser();
          afficher(undefined);
          ouvrir(!ouvert());
        }}
      >
        <span aria-hidden="true">
          <Icone nom="inviter" libelle={texte().invitations} />
        </span>
        {texte().invitations}
      </button>
      <Show when={ouvert()}>
        <p>{texte().explication}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const adresse = String(
              new FormData(e.currentTarget).get("adresse"),
            ).trim();
            void actualiser("POST", adresse);
          }}
        >
          <label>
            {texte().destinataire}
            <input type="email" name="adresse" autocomplete="off" required />
          </label>
          <button disabled={occupe()} type="submit">
            {texte().creer}
          </button>
        </form>
        <Show when={erreur()}>
          <p role="alert">{erreur()}</p>
        </Show>
        <Show when={lien()} keyed>
          {(valeur) => (
            <div class={styles.lien}>
              <p>{texte().transmettre}</p>
              <input
                aria-label={texte().lien}
                readonly
                value={valeur.url}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button type="button" onClick={() => void copier(valeur.url)}>
                {texte().copier}
              </button>
              <span role="status">{copie()}</span>
            </div>
          )}
        </Show>
        <For each={attente()}>
          {(item) => (
            <div class={styles.ligne}>
              <span>{item.adresse}</span>
              <button
                type="button"
                disabled={occupe()}
                aria-label={`${texte().revoquer} · ${item.adresse}`}
                onClick={() => void actualiser("DELETE", item.adresse)}
              >
                {texte().revoquer}
              </button>
            </div>
          )}
        </For>
      </Show>
    </section>
  );
}
