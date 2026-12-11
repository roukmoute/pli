import { createSignal, For, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import styles from "../courrier/courrier.module.css";
import { t } from "../i18n";
import { ApiError } from "../sync/api";
import { basculerAppareil, oublierBoite } from "../sync/cache";
import {
  allerDansBoite,
  annoncerRetrait,
  confirmerBoite,
  effacerPosition,
  memoriserPage,
} from "../sync/onglet";
import {
  ajouterBoite,
  type ComptesLies,
  choisirBoite,
  lireComptes,
  retirerBoite,
  type Session,
} from "../sync/session";
import { Deconnexion } from "./Deconnexion";
import type { Labels } from "./language";

export default function Boites(props: {
  compte: number;
  adresse: string;
  toutes?: boolean;
  textes: Labels;
  fermer: (bouton: HTMLButtonElement) => Promise<void>;
  echec: boolean;
  conserver: () => Promise<string | undefined>;
  /** Une saisie n’est encore que sur cet appareil. */
  aEnregistrer: () => boolean;
  /** Enregistre en ligne les saisies ; rend la raison d’un échec. */
  enregistrer: () => Promise<string | undefined>;
}) {
  const [comptes, remplir] = createSignal<ComptesLies>();
  const [mode, ouvrir] = createSignal<"liste" | "ajout" | "retrait">("liste");
  const [occupe, occuper] = createSignal(false);
  const [erreur, signaler] = createSignal("");
  let menu!: HTMLDetailsElement;
  let sommaire!: HTMLElement;
  let enCours = false;
  async function actualiser() {
    signaler("");
    ouvrir("liste");
    try {
      remplir(await lireComptes());
    } catch {
      signaler("La liste des boîtes est indisponible.");
    }
  }
  async function changer(
    action: () => Promise<Session | undefined>,
    choix?: "retrait" | "toutes" | "filtre",
  ) {
    const retrait = choix === "retrait";
    if (enCours) return;
    enCours = true;
    occuper(true);
    signaler("");
    try {
      const obstacle = await props.conserver();
      if (obstacle) {
        signaler(obstacle);
        return;
      }
      const prochaine = await action();
      if (!retrait) {
        const nouvelleSaisie = await props.conserver();
        if (nouvelleSaisie) {
          signaler(nouvelleSaisie);
          return;
        }
      }
      memoriserPage(props.compte);
      if (retrait) {
        await oublierBoite(props.compte);
        effacerPosition(props.compte);
        annoncerRetrait(props.compte);
      }
      if (prochaine) {
        await basculerAppareil(prochaine);
        allerDansBoite(prochaine.account_id, retrait ? undefined : choix);
      } else {
        confirmerBoite();
        location.replace("/reception");
      }
    } catch (cause) {
      signaler(
        cause instanceof ApiError
          ? cause.message
          : "La connexion a été interrompue. Réessayez.",
      );
    } finally {
      enCours = false;
      occuper(false);
    }
  }
  function ajouter(form: HTMLFormElement) {
    const donnees = new FormData(form);
    return changer(
      () =>
        ajouterBoite(
          String(donnees.get("adresse")).trim(),
          String(donnees.get("secret")),
        ),
      "toutes",
    );
  }
  return (
    <details
      ref={menu}
      class={styles.compte}
      onToggle={() => {
        if (menu.open) void actualiser();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          menu.open = false;
          sommaire.focus();
        }
      }}
    >
      <summary
        ref={sommaire}
        aria-label={props.toutes ? "Toutes les boîtes" : props.adresse}
      >
        <span aria-hidden="true">
          <Avatar nom={props.adresse} />
        </span>
        <span class={styles.adresse}>
          {props.toutes ? "Toutes les boîtes" : props.adresse}
        </span>
      </summary>
      <div class={styles.actionsCompte}>
        <Show when={mode() === "liste"}>
          <Show when={comptes()?.boites[1]}>
            <button
              type="button"
              class={styles.boite}
              disabled={occupe() || props.toutes}
              onClick={() =>
                void changer(() => choisirBoite(props.compte), "toutes")
              }
            >
              Toutes les boîtes
            </button>
          </Show>
          <For each={comptes()?.boites}>
            {(boite) => (
              <button
                type="button"
                class={styles.boite}
                disabled={
                  occupe() || (!props.toutes && boite.id === props.compte)
                }
                aria-current={
                  !props.toutes && boite.id === props.compte
                    ? "true"
                    : undefined
                }
                onClick={() =>
                  void changer(
                    () => choisirBoite(boite.id),
                    props.toutes ? "filtre" : undefined,
                  )
                }
              >
                <span aria-hidden="true">
                  <Avatar nom={boite.adresse} />
                </span>
                <span>{boite.adresse}</span>
              </button>
            )}
          </For>
          <Show when={comptes()?.gestion}>
            <button
              type="button"
              disabled={occupe()}
              onClick={() => ouvrir("ajout")}
            >
              Ajouter une boîte
            </button>
            <button
              type="button"
              disabled={occupe()}
              onClick={() => ouvrir("retrait")}
            >
              {props.toutes
                ? `Retirer ${props.adresse}`
                : "Retirer cette boîte"}
            </button>
          </Show>
          <a
            href="/historique-du-tri"
            onClick={() => {
              menu.open = false;
            }}
          >
            {t("screenHistory")}
          </a>
          <a
            href="/regles"
            onClick={() => {
              menu.open = false;
            }}
          >
            {t("rules")}
          </a>
          <a
            href="/reglages"
            onClick={() => {
              menu.open = false;
            }}
          >
            {t("settings")}
          </a>
          <Deconnexion
            libelle={props.textes.close}
            fermer={props.fermer}
            aEnregistrer={props.aEnregistrer}
            enregistrer={props.enregistrer}
          />
          <Show when={props.echec}>
            <p role="alert">{props.textes.offline}</p>
          </Show>
        </Show>
        <Show when={mode() === "ajout"}>
          <form
            class={styles.formBoite}
            onSubmit={(e) => {
              e.preventDefault();
              void ajouter(e.currentTarget);
            }}
          >
            <strong>Ajouter une boîte</strong>
            <label>
              {props.textes.address}
              <input
                name="adresse"
                type="email"
                required
                autocomplete="username"
                autocapitalize="none"
                spellcheck="false"
              />
            </label>
            <label>
              {props.textes.password}
              <input
                name="secret"
                type="password"
                required
                autocomplete="current-password"
              />
            </label>
            <button type="submit" disabled={occupe()}>
              Rattacher la boîte
            </button>
            <button
              type="button"
              disabled={occupe()}
              onClick={() => ouvrir("liste")}
            >
              Annuler
            </button>
          </form>
        </Show>
        <Show when={mode() === "retrait"}>
          <strong>Retirer {props.adresse} de Pli ?</strong>
          <p>
            Pli effacera son index, ses brouillons locaux, ses fichiers
            temporaires et sa copie en cache sur cet appareil. Le courrier reste
            chez votre hébergeur.
          </p>
          <button
            type="button"
            disabled={occupe()}
            onClick={() =>
              void changer(() => retirerBoite(props.compte), "retrait")
            }
          >
            Retirer de Pli
          </button>
          <button
            type="button"
            disabled={occupe()}
            onClick={() => ouvrir("liste")}
          >
            Annuler
          </button>
        </Show>
        <Show when={erreur()}>
          <p role="alert">{erreur()}</p>
        </Show>
      </div>
    </details>
  );
}
