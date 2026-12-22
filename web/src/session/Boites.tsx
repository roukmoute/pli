import { useLocation, useNavigate } from "@solidjs/router";
import { createSignal, For, Loading, lazy, onSettled, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import styles from "../courrier/courrier.module.css";
import { type CleLibelle, t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import { ApiError } from "../sync/api";
import { basculerAppareil, oublierBoite } from "../sync/cache";
import {
  allerDansBoite,
  annoncerRetrait,
  confirmerBoite,
  effacerPosition,
  memoriserPage,
  type PageQuittee,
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

const Invitations = lazy(() => import("./installation/Invitations"));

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
  const lieu = useLocation<{ retour?: string; page?: PageQuittee }>();
  const naviguer = useNavigate();
  let enCours = false;
  onSettled(() => void actualiser());
  // Le retour ramène à la page d’où l’on venait, ou à la Réception.
  function revenir() {
    if (lieu.state?.retour) naviguer(-1);
    else naviguer("/reception", { replace: true });
  }
  async function actualiser() {
    signaler("");
    ouvrir("liste");
    try {
      remplir(await lireComptes());
    } catch {
      signaler(t("mailboxesUnavailable"));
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
      memoriserPage(props.compte, lieu.state?.page);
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
        cause instanceof ApiError ? cause.message : t("connectionInterrupted"),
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
    <main class={styles.defilement}>
      <div class={styles.pageCompte}>
        <button type="button" class={styles.retourCompte} onClick={revenir}>
          {t("back")}
        </button>
        <h1>{t("accountTitle")}</h1>
        <section class={styles.carteCompte} aria-labelledby="compte-boites">
          <h2 id="compte-boites">{t("mailboxesTitle")}</h2>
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
                  {t("allMailboxes")}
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
                    <Show when={boite.a_reconnecter}>
                      {" "}
                      <span class={styles.aReconnecter}>
                        {t("reconnectBadge")}
                      </span>
                    </Show>
                  </button>
                )}
              </For>
              <Show when={comptes()?.gestion}>
                <button
                  type="button"
                  disabled={occupe()}
                  onClick={() => ouvrir("ajout")}
                >
                  {t("addMailbox")}
                </button>
                <Show when={!comptes()?.administrateur || comptes()?.boites[1]}>
                  <button
                    type="button"
                    disabled={occupe()}
                    onClick={() => ouvrir("retrait")}
                  >
                    {props.toutes
                      ? `${t("removeMailboxOf")} ${props.adresse}`
                      : t("removeThisMailbox")}
                  </button>
                </Show>
              </Show>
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
                <strong>{t("addMailbox")}</strong>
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
                  {t("attachMailbox")}
                </button>
                <button
                  type="button"
                  disabled={occupe()}
                  onClick={() => ouvrir("liste")}
                >
                  {t("cancel")}
                </button>
              </form>
            </Show>
            <Show when={mode() === "retrait"}>
              <strong>
                {t("removeMailboxOf")} {props.adresse}{" "}
                {t("removeMailboxFromPli")}
              </strong>
              <p>{t("removeMailboxHelp")}</p>
              <button
                type="button"
                disabled={occupe()}
                onClick={() =>
                  void changer(() => retirerBoite(props.compte), "retrait")
                }
              >
                {t("removeFromPli")}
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
        </section>
        <Show when={comptes()?.administrateur}>
          <Loading>
            <Invitations />
          </Loading>
        </Show>
        <nav aria-label={t("accountSections")}>
          <ul class={styles.rubriques}>
            <For each={RUBRIQUES}>
              {([chemin, libelle, icone]) => (
                <li>
                  <a href={chemin}>
                    <span aria-hidden="true">
                      <Icone nom={icone} libelle={t(libelle)} />
                    </span>
                    {t(libelle)}
                  </a>
                </li>
              )}
            </For>
          </ul>
        </nav>
      </div>
    </main>
  );
}

// Rubriques de la page de compte, chacune avec son icône.
const RUBRIQUES: readonly (readonly [string, CleLibelle, NomIcone])[] = [
  ["/reglages", "settings", "reglages"],
  ["/regles", "rules", "regles"],
  ["/absence", "absenceTitle", "absence"],
  ["/historique-du-tri", "screenHistory", "historique"],
  ["/recyclage", "recycling", "recyclage"],
];

/**
 * Avatar de la barre du haut : il mène à la page « Comptes et réglages » et rappelle la
 * page quittée, que le retour retrouve. Son nom est l’adresse, ou « Toutes les boîtes ».
 */
export function LienCompte(props: { adresse: string; toutes?: boolean }) {
  const lieu = useLocation<{ retour?: string }>();
  const naviguer = useNavigate();
  return (
    <a
      href="/compte"
      class={styles.compte}
      onClick={(e) => {
        e.preventDefault();
        // La boîte quittée depuis la page de compte retrouvera cette page, et son retour.
        const page = { chemin: lieu.pathname, retour: lieu.state?.retour };
        naviguer("/compte", { state: { retour: lieu.pathname, page } });
      }}
    >
      <span aria-hidden="true">
        <Avatar nom={props.adresse} />
      </span>
      <span class={styles.adresse}>
        {props.toutes ? t("allMailboxes") : props.adresse}
      </span>
    </a>
  );
}
