import { useLocation, useNavigate } from "@solidjs/router";
import { createSignal, For, Loading, lazy, onSettled, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import styles from "../courrier/courrier.module.css";
import "../courrier/etiquettes.module.css";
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
import compte from "./boites.module.css";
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
  const lieu = useLocation<{ page?: PageQuittee }>();
  let enCours = false;
  onSettled(() => void actualiser());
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
  function annuler() {
    signaler("");
    ouvrir("liste");
  }
  return (
    <main class={`${styles.defilement} ${compte.fond}`}>
      <div class={compte.page}>
        <h1>{t("accountTitle")}</h1>
        <section class={compte.groupe} aria-label={t("mailboxesTitle")}>
          <Show when={mode() === "liste"}>
            <Show when={comptes()?.boites[1]}>
              <button
                type="button"
                class={compte.ligne}
                aria-current={props.toutes ? "true" : undefined}
                disabled={occupe() || props.toutes}
                onClick={() =>
                  void changer(() => choisirBoite(props.compte), "toutes")
                }
              >
                <span aria-hidden="true">
                  <Icone nom="reception" libelle={t("mailboxesTitle")} />
                </span>
                {t("allMailboxes")}
                <Repere actif={props.toutes} />
              </button>
            </Show>
            <For each={comptes()?.boites}>
              {(boite) => {
                const active = () => !props.toutes && boite.id === props.compte;
                const nom =
                  boite.nom ||
                  boite.adresse.split("@")[0].replace(/[._-]+/g, " ");
                return (
                  <button
                    type="button"
                    class={`${compte.ligne} ${compte.boite}`}
                    disabled={occupe() || active()}
                    aria-current={active() ? "true" : undefined}
                    aria-labelledby={`adresse-boite-${boite.id}`}
                    aria-describedby={`nom-boite-${boite.id}`}
                    onClick={() =>
                      void changer(
                        () => choisirBoite(boite.id),
                        props.toutes ? "filtre" : undefined,
                      )
                    }
                  >
                    <span
                      class={compte.portrait}
                      data-couleur={boite.couleur}
                      aria-hidden="true"
                    >
                      <Avatar nom={nom} />
                    </span>
                    <span class={compte.identite}>
                      <strong
                        id={`nom-boite-${boite.id}`}
                        data-defaut={!boite.nom}
                      >
                        {nom}
                      </strong>
                      <span id={`adresse-boite-${boite.id}`}>
                        <bdi>{boite.adresse}</bdi>
                        <Show when={boite.a_reconnecter}>
                          {" "}
                          <span class={compte.alerte}>
                            {t("reconnectBadge")}
                          </span>
                        </Show>
                      </span>
                    </span>
                    <Repere actif={active()} />
                  </button>
                );
              }}
            </For>
            <Show when={comptes()?.gestion}>
              <button
                type="button"
                disabled={occupe()}
                class={compte.ligne}
                onClick={() => ouvrir("ajout")}
              >
                <span class={compte.plus} aria-hidden="true">
                  +
                </span>
                {t("addMailbox")}
              </button>
              <Show when={!comptes()?.administrateur || comptes()?.boites[1]}>
                <button
                  type="button"
                  disabled={occupe()}
                  class={compte.ligne}
                  onClick={() => ouvrir("retrait")}
                >
                  <span class={compte.plus} aria-hidden="true">
                    −
                  </span>
                  {props.toutes
                    ? `${t("removeMailboxOf")} ${props.adresse}`
                    : t("removeThisMailbox")}
                </button>
              </Show>
            </Show>
          </Show>
          <Show when={mode() === "ajout"}>
            <form
              class={compte.formulaire}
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
              <div class={compte.actions}>
                <button type="submit" disabled={occupe()}>
                  {t("attachMailbox")}
                </button>
                <button type="button" disabled={occupe()} onClick={annuler}>
                  {t("cancel")}
                </button>
              </div>
            </form>
          </Show>
          <Show when={mode() === "retrait"}>
            <div class={compte.formulaire}>
              <strong>
                {t("removeMailboxOf")} {props.adresse}{" "}
                {t("removeMailboxFromPli")}
              </strong>
              <p>{t("removeMailboxHelp")}</p>
              <div class={compte.actions}>
                <button
                  class={compte.danger}
                  type="button"
                  disabled={occupe()}
                  onClick={() =>
                    void changer(() => retirerBoite(props.compte), "retrait")
                  }
                >
                  {t("removeFromPli")}
                </button>
                <button type="button" disabled={occupe()} onClick={annuler}>
                  {t("cancel")}
                </button>
              </div>
            </div>
          </Show>
          <Show when={erreur()}>
            <p role="alert">{erreur()}</p>
          </Show>
          <Show when={comptes()?.administrateur}>
            <Loading>
              <Invitations />
            </Loading>
          </Show>
        </section>
        <nav aria-label={t("accountSections")}>
          <ul class={compte.groupe}>
            <For each={RUBRIQUES}>
              {([chemin, libelle, icone]) => (
                <li>
                  <a class={compte.ligne} href={chemin}>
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
        <Show when={mode() === "liste"}>
          <div class={compte.groupe}>
            <Deconnexion
              libelle={props.textes.close}
              fermer={props.fermer}
              aEnregistrer={props.aEnregistrer}
              enregistrer={props.enregistrer}
            />
            <Show when={props.echec}>
              <p role="alert">{props.textes.offline}</p>
            </Show>
          </div>
        </Show>
      </div>
    </main>
  );
}

function Repere(props: { actif?: boolean }) {
  return (
    <span class={compte.repere} aria-hidden="true">
      <Icone
        nom={props.actif ? "coche" : "chevron"}
        libelle={t("mailboxesTitle")}
      />
    </span>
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
