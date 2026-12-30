import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { t } from "../i18n";
import { ApiError, request } from "../sync/api";
import type { BoiteReception } from "../sync/reception-unifiee";
import type { BoiteLiee } from "../sync/session";
import styles from "./etiquettes.module.css";

const couleurs = [
  "colorBlue",
  "colorAmber",
  "colorGreen",
  "colorPink",
  "colorViolet",
  "colorTurquoise",
] as const;
export type Repere = BoiteReception["etiquette"] & { adresse: string };
export const ETIQUETTE_MODIFIEE = "pli:etiquette-modifiee";

/** Même libellé et même palette que la Réception unifiée, indépendamment de l’identité d’envoi. */
export function EtiquetteCompte(props: { boite: BoiteLiee }) {
  const repere = (): Repere => {
    const { adresse, id, libelle, couleur } = props.boite;
    return {
      adresse,
      nom: libelle || Array.from(adresse.split("@")[0]).slice(0, 32).join(""),
      couleur: couleur ?? (id - 1) % couleurs.length,
    };
  };
  return <EtiquetteBoite boite={repere()} />;
}

/** Deux noms identiques gardent une origine lisible même sans la couleur. */
export function reperesDesBoites(boites: BoiteReception[]) {
  const parNom = new Map<string, BoiteReception[]>();
  for (const boite of boites) {
    const nom = boite.etiquette.nom.normalize().toLocaleLowerCase("fr");
    const groupe = parNom.get(nom);
    if (groupe) groupe.push(boite);
    else parNom.set(nom, [boite]);
  }
  const reperes = new Map<number, Repere>();
  for (const homonymes of parNom.values()) {
    for (const b of homonymes) {
      reperes.set(b.id, {
        adresse: b.adresse,
        couleur: b.etiquette.couleur,
        nom: homonymes.length > 1 ? b.adresse : b.etiquette.nom,
      });
    }
  }
  return reperes;
}

export function EtiquetteBoite(props: { boite: Repere }) {
  return (
    <small
      class={styles.etiquette}
      data-couleur={props.boite.couleur}
      data-adresse={props.boite.nom === props.boite.adresse ? "oui" : undefined}
      title={props.boite.adresse}
    >
      <bdi>{props.boite.nom}</bdi>
    </small>
  );
}

function Formulaire(props: {
  boites: BoiteReception[];
  terminer: () => void;
  actualiser: () => Promise<void>;
}) {
  const [id, choisir] = createSignal<number>();
  const boite = createMemo(
    () => props.boites.find((b) => b.id === id()) ?? props.boites[0],
  );
  const [occupe, occuper] = createSignal(false);
  const [erreur, signaler] = createSignal("");
  async function enregistrer(form: HTMLFormElement) {
    if (occupe()) return;
    const saisie = new FormData(form);
    const nom = String(saisie.get("nom")).trim();
    if (!nom) {
      signaler(t("labelNameMissing"));
      return;
    }
    signaler("");
    occuper(true);
    try {
      await request(`/accounts/${boite().id}/etiquette`, "PUT", {
        nom,
        couleur: Number(saisie.get("couleur")),
      });
      window.dispatchEvent(new Event(ETIQUETTE_MODIFIEE));
      await props.actualiser();
      if (form.isConnected) props.terminer();
    } catch (cause) {
      signaler(
        cause instanceof ApiError ? cause.message : t("labelSaveFailed"),
      );
    } finally {
      occuper(false);
    }
  }
  return (
    <form
      class={styles.formulaire}
      aria-label={t("customizeLabel")}
      onSubmit={(e) => {
        e.preventDefault();
        void enregistrer(e.currentTarget);
      }}
    >
      <fieldset disabled={occupe()}>
        <label class={styles.champ}>
          {t("labelMailbox")}
          <select
            value={boite().id}
            onChange={(e) => {
              choisir(Number(e.currentTarget.value));
              signaler("");
            }}
          >
            <For each={props.boites}>
              {(b) => <option value={b.id}>{b.adresse}</option>}
            </For>
          </select>
        </label>
        <Show when={boite().id} keyed>
          {(_id) => {
            // La saisie reste celle du formulaire si le flux actualise les compteurs.
            const initiale = untrack(() => boite().etiquette);
            return (
              <>
                <label class={styles.champ}>
                  {t("labelName")}
                  <input
                    name="nom"
                    required
                    value={initiale.nom}
                    autocomplete="off"
                  />
                </label>
                <fieldset class={styles.palette}>
                  <legend>{t("labelColor")}</legend>
                  <For each={couleurs}>
                    {(couleur, index) => (
                      <label class={styles.nuance} data-couleur={index()}>
                        <input
                          type="radio"
                          name="couleur"
                          aria-label={t(couleur)}
                          value={index()}
                          checked={index() === initiale.couleur}
                        />
                        <span aria-hidden="true">✓</span>
                      </label>
                    )}
                  </For>
                </fieldset>
              </>
            );
          }}
        </Show>
        <Show when={erreur()}>{(e) => <p role="alert">{e()}</p>}</Show>
        <div class={styles.commandes}>
          <button type="submit">{t("save")}</button>
          <button type="button" onClick={props.terminer}>
            {t("cancel")}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function ReglageEtiquettes(props: {
  boites: BoiteReception[];
  actualiser: () => Promise<void>;
}) {
  const [ouvert, ouvrir] = createSignal(false);
  let bouton!: HTMLButtonElement;
  function fermer() {
    ouvrir(false);
    bouton.focus();
  }
  return (
    <>
      <button
        class={styles.reglage}
        ref={bouton}
        type="button"
        aria-expanded={ouvert() ? "true" : "false"}
        aria-controls="etiquettes-boites"
        onClick={() => ouvrir(!ouvert())}
      >
        {t("mailboxLabels")}
      </button>
      <section
        id="etiquettes-boites"
        aria-label={t("mailboxLabels")}
        class={styles.editeur}
        hidden={!ouvert()}
        // Échap renonce aux étiquettes, comme Annuler, et rend le focus au bouton.
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          e.preventDefault();
          fermer();
        }}
      >
        <Show when={ouvert() && props.boites.length > 0}>
          <Formulaire
            boites={props.boites}
            actualiser={props.actualiser}
            terminer={fermer}
          />
        </Show>
      </section>
    </>
  );
}
