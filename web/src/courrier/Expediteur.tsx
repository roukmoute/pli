import { For, Show } from "solid-js";
import { t } from "../i18n";
import { type Identite, libelleIdentite } from "../sync/identites";
import type { Redaction } from "../sync/redaction";

const meme = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Ligne De d’une rédaction : l’identité du brouillon, avec le nom affiché qu’il a pris.
 * Quand la boîte a plusieurs identités, un sélecteur permet d’en changer.
 */
export function LigneExpediteur(props: {
  redaction: Redaction;
  identites: readonly Identite[];
  /** Adresse de la boîte, tant que ses identités ne sont pas lues. */
  adresse: string;
  class?: string;
}) {
  const adresse = () =>
    props.redaction.contenu().identite ??
    props.redaction.expediteur()?.adresse ??
    props.identites[0]?.adresse ??
    props.adresse;
  // Un brouillon enregistré garde le nom qu’il a pris, une autre identité le sien.
  const libelle = () => {
    const choisie = adresse();
    const enregistre = props.redaction.expediteur();
    if (enregistre && meme(enregistre.adresse, choisie))
      return libelleIdentite(enregistre);
    const identite = props.identites.find((i) => meme(i.adresse, choisie));
    return libelleIdentite(identite ?? { nom: "", adresse: choisie });
  };
  return (
    <Show
      when={props.identites.length > 1}
      fallback={
        <p class={props.class}>
          <span>{t("fromIdentity")}</span> <span>{libelle()}</span>
        </p>
      }
    >
      <p class={props.class}>
        <span>{t("fromIdentity")}</span>{" "}
        <select
          aria-label={t("fromIdentity")}
          onChange={(e) =>
            props.redaction.modifier({ identite: e.currentTarget.value })
          }
        >
          <For each={props.identites}>
            {(identite) => (
              <option
                value={identite.adresse}
                selected={meme(identite.adresse, adresse())}
              >
                {meme(identite.adresse, adresse())
                  ? libelle()
                  : libelleIdentite(identite)}
              </option>
            )}
          </For>
        </select>
      </p>
    </Show>
  );
}
