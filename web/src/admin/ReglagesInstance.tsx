import { createSignal, For, onSettled, Show } from "solid-js";
import {
  type ReglageInstance,
  type ReglagesInstance,
  readInstanceSettings,
  saveInstanceSettings,
} from "../sync/servers";
import styles from "./admin.module.css";
import { messageErreur } from "./erreur";

type Choix = keyof Omit<ReglagesInstance, "lignes_par_page">;

/** Réglages à liste de valeurs, avec leur libellé et celui de chaque valeur. */
const LISTES: readonly [Choix, string, readonly [string, string][]][] = [
  [
    "theme",
    "Thème",
    [
      ["clair", "Clair"],
      ["sombre", "Sombre"],
      ["systeme", "Comme l’appareil"],
    ],
  ],
  [
    "langue",
    "Langue",
    [
      ["fr", "Français"],
      ["en", "English"],
    ],
  ],
  [
    "format_horaire",
    "Écriture des heures",
    [
      ["24h", "Sur 24 heures"],
      ["12h", "Sur 12 heures"],
    ],
  ],
  [
    "largeur_lecture",
    "Largeur de lecture",
    [
      ["normale", "Normale"],
      ["large", "Large"],
    ],
  ],
  [
    "densite",
    "Densité des listes",
    [
      ["confortable", "Confortable"],
      ["compacte", "Compacte"],
    ],
  ],
];

/** Case qui laisse chaque compte, ou chaque appareil, surcharger le réglage. */
function Libre(props: {
  reglage: ReglageInstance<unknown>;
  changer: (modifiable: boolean) => void;
}) {
  return (
    <label>
      <input
        type="checkbox"
        checked={props.reglage.modifiable}
        onChange={(e) => props.changer(e.currentTarget.checked)}
      />{" "}
      Modifiable par chaque compte
    </label>
  );
}

/**
 * Réglages de toute l’instance. Chacun dit si les comptes peuvent le surcharger : sinon,
 * il s’impose et paraît hérité, non modifiable, dans leurs préférences.
 */
export function ReglagesInstanceForm(props: { token: string }) {
  const [reglages, poser] = createSignal<ReglagesInstance>();
  const [message, annoncer] = createSignal("");
  const [erreur, signaler] = createSignal("");
  onSettled(() => {
    readInstanceSettings(props.token).then(poser, (cause) =>
      signaler(messageErreur(cause)),
    );
  });
  // Chaque valeur proposée vient de la liste de son réglage.
  function changer(
    cle: keyof ReglagesInstance,
    partiel: Partial<ReglageInstance<unknown>>,
  ) {
    poser(
      (avant) =>
        avant &&
        ({
          ...avant,
          [cle]: { ...avant[cle], ...partiel },
        } as ReglagesInstance),
    );
    annoncer("");
    signaler("");
  }
  async function enregistrer(voulus: ReglagesInstance) {
    try {
      poser(await saveInstanceSettings(props.token, voulus));
      annoncer("Réglages de l’instance enregistrés.");
    } catch (cause) {
      signaler(messageErreur(cause));
    }
  }
  return (
    <section aria-labelledby="titre-reglages">
      <h2 id="titre-reglages">Réglages de l’instance</h2>
      <Show
        when={reglages()}
        fallback={
          <Show
            when={erreur()}
            fallback={<p role="status">Lecture des réglages…</p>}
          >
            <p role="alert">{erreur()}</p>
          </Show>
        }
      >
        {(courants) => (
          <form
            class={styles.controls}
            onSubmit={(e) => {
              e.preventDefault();
              void enregistrer(courants());
            }}
          >
            <For each={LISTES}>
              {([cle, libelle, valeurs]) => (
                <fieldset>
                  <legend>{libelle}</legend>
                  <select
                    aria-label={libelle}
                    onChange={(e) =>
                      changer(cle, { valeur: e.currentTarget.value })
                    }
                  >
                    <For each={valeurs}>
                      {([valeur, nom]) => (
                        <option
                          value={valeur}
                          selected={courants()[cle].valeur === valeur}
                        >
                          {nom}
                        </option>
                      )}
                    </For>
                  </select>
                  <Libre
                    reglage={courants()[cle]}
                    changer={(modifiable) => changer(cle, { modifiable })}
                  />
                </fieldset>
              )}
            </For>
            <fieldset>
              <legend>Fils par page</legend>
              <input
                aria-label="Fils par page"
                type="number"
                min="1"
                max="100"
                placeholder="Taille du serveur"
                value={courants().lignes_par_page.valeur ?? ""}
                onInput={(e) => {
                  const saisie = e.currentTarget.value.trim();
                  changer("lignes_par_page", {
                    valeur: saisie ? Number(saisie) : null,
                  });
                }}
              />
              <Libre
                reglage={courants().lignes_par_page}
                changer={(modifiable) =>
                  changer("lignes_par_page", { modifiable })
                }
              />
            </fieldset>
            <div class={styles.actions}>
              <button type="submit">Enregistrer les réglages</button>
            </div>
            <Show when={message()}>
              <p role="status">{message()}</p>
            </Show>
            <Show when={erreur()}>
              <p role="alert">{erreur()}</p>
            </Show>
          </form>
        )}
      </Show>
    </section>
  );
}
