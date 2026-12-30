import { useLocation, useNavigate } from "@solidjs/router";
import {
  createSignal,
  For,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { Avatar } from "../components/Avatar";
import { IdentiteMenu } from "../courrier/AccesBoites";
import menu from "../courrier/acces-boites.module.css";
import { EtiquetteCompte } from "../courrier/Etiquettes";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { ApiError } from "../sync/api";
import {
  ajouterBoite,
  type BoiteLiee,
  type ComptesLies,
  type Session,
  verifierBoite,
} from "../sync/session";
import type { Labels } from "./language";
import styles from "./rattachement.module.css";

type Props = {
  compte: number;
  adresse: string;
  comptes?: ComptesLies;
  textes: Labels;
  occupe: boolean;
  erreur: string;
  relire: () => void;
  modifier: () => void;
  rattacher: (action: () => Promise<Session>) => Promise<void>;
};

export function Rattachement(props: Props) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  return (
    <div class={styles.parcours}>
      <button
        type="button"
        class={styles.retour}
        disabled={props.occupe}
        onClick={() =>
          naviguer("/compte", { replace: true, state: lieu.state })
        }
      >
        <span aria-hidden="true">←</span> {t("accountTitle")}
      </button>
      <Show
        when={props.comptes}
        fallback={
          <Show
            when={props.erreur}
            fallback={<p role="status">{t("mailboxesLoading")}</p>}
          >
            <p role="alert">{props.erreur}</p>
            <button type="button" class={styles.action} onClick={props.relire}>
              {t("retry")}
            </button>
          </Show>
        }
      >
        {(comptes) => (
          <Show
            when={comptes().gestion}
            fallback={<p role="alert">{t("linkDenied")}</p>}
          >
            <Parcours {...props} boites={comptes().boites} />
          </Show>
        )}
      </Show>
    </div>
  );
}

type Etape = "presentation" | "connexion" | "confirmation" | "bilan" | "menu";

function Parcours(props: Props & { boites: BoiteLiee[] }) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  const principale = props.boites[0];
  const nouvelle = props.boites.slice(1).find((b) => b.id === props.compte);
  const [etape, aller] = createSignal<Etape>(
    nouvelle && new URLSearchParams(lieu.search).has("liee")
      ? "bilan"
      : "presentation",
  );
  const [adresse, saisir] = createSignal("");
  const [erreur, signaler] = createSignal("");
  const [verification, patienter] = createSignal(false);
  const [session, retenir] = createSignal<Session>();
  const controle = new AbortController();
  let secret = "";
  let enCours = false;
  onCleanup(() => {
    controle.abort();
    secret = "";
  });
  async function verifier(formulaire: HTMLFormElement) {
    if (enCours) return;
    enCours = true;
    signaler("");
    patienter(true);
    const donnees = new FormData(formulaire);
    const motDePasse = String(donnees.get("secret"));
    try {
      const boite = await verifierBoite(
        String(donnees.get("adresse")).trim(),
        motDePasse,
        controle.signal,
      );
      if (controle.signal.aborted) return;
      if (props.boites.some((b) => b.adresse === boite.adresse)) {
        signaler(t("linkDuplicate"));
        return;
      }
      saisir(boite.adresse);
      secret = motDePasse;
      aller("confirmation");
    } catch (cause) {
      signaler(
        cause instanceof ApiError ? cause.message : t("connectionInterrupted"),
      );
    } finally {
      enCours = false;
      patienter(false);
    }
  }

  // Si une saisie locale retarde le changement de boîte, reprendre sans second POST.
  async function lier() {
    const dejaLiee = session();
    if (dejaLiee) return dejaLiee;
    const prochaine = await ajouterBoite(adresse(), secret);
    secret = "";
    retenir(prochaine);
    return prochaine;
  }

  return (
    <div>
      <Switch>
        <Match when={etape() === "presentation"}>
          <Presentation
            principale={principale}
            commencer={() => aller("connexion")}
          />
        </Match>
        <Match when={etape() === "connexion"}>
          <Titre texte={t("linkStart")} />
          <p>
            {t("linkSignedIn")}{" "}
            <strong>
              <bdi>{props.adresse}</bdi>
            </strong>
            . {t("linkCredentials")}
          </p>
          <form
            class={`${styles.carte} ${styles.connexion}`}
            onSubmit={(e) => {
              e.preventDefault();
              void verifier(e.currentTarget);
            }}
          >
            <label>
              {props.textes.address}
              <input
                name="adresse"
                type="email"
                required
                autocomplete="username"
                autocapitalize="none"
                spellcheck="false"
                value={adresse()}
                readonly={verification()}
              />
            </label>
            <label>
              {props.textes.password}
              <input
                name="secret"
                type="password"
                required
                autocomplete="current-password"
                readonly={verification()}
              />
            </label>
            <Show when={erreur()}>
              <p role="alert">{erreur()}</p>
            </Show>
            <button
              type="submit"
              class={styles.action}
              disabled={verification()}
            >
              {verification() ? t("linkChecking") : t("linkVerify")}
            </button>
          </form>
        </Match>
        <Match when={etape() === "confirmation"}>
          <div class={styles.carte}>
            <Titre texte={t("linkConfirm")} />
            <p>
              {t("linkConfirmIntro")} <bdi>{principale.adresse}</bdi>.{" "}
              {t("linkReversible")}
            </p>
            <div class={`${styles.encart} ${styles.choix}`}>
              <span class={styles.avatar} aria-hidden="true">
                <Avatar nom={adresse()} />
              </span>
              <div>
                <strong>
                  <bdi>{adresse()}</bdi>
                </strong>
                <div>{adresse().split("@")[0]}</div>
              </div>
              <button
                type="button"
                class={styles.action}
                disabled={props.occupe}
                onClick={() => void props.rattacher(lier)}
              >
                {props.occupe
                  ? t("linkPending")
                  : session()
                    ? t("retry")
                    : t("attachMailbox")}
              </button>
            </div>
            <Show when={props.erreur}>
              <p role="alert">{props.erreur}</p>
            </Show>
            <Show when={!session()}>
              <button
                type="button"
                class={styles.modifier}
                disabled={props.occupe}
                onClick={() => {
                  secret = "";
                  props.modifier();
                  aller("connexion");
                }}
              >
                {t("linkChange")}
              </button>
            </Show>
          </div>
        </Match>
        <Match when={etape() === "bilan"}>
          <div class={styles.carte}>
            <Coche />
            <Titre texte={t("linkDone")} />
            <ul class={styles.encart}>
              <li>
                <Coche />
                <span>
                  <bdi>{props.adresse}</bdi> {t("linkTogether")}{" "}
                  <bdi>{principale.adresse}</bdi>.
                </span>
              </li>
              <li>
                <Coche />
                <span>
                  {t("linkSecrets")}{" "}
                  <strong>
                    {t("linkLoginAnswer")}{" "}
                    <mark>
                      <bdi>{principale.adresse}</bdi>
                    </mark>
                    .
                  </strong>
                </span>
              </li>
            </ul>
            <p class={styles.note}>{t("linkOnly")}</p>
            <button
              type="button"
              class={styles.action}
              onClick={() => aller("menu")}
            >
              {t("linkNext")}
            </button>
          </div>
        </Match>
        <Match when={etape() === "menu"}>
          <div class={styles.carte}>
            <Coche />
            <Titre texte={t("linkSwitch")} />
            <p>{t("linkAvatar")}</p>
            <Apercu boites={props.boites} adresse={props.adresse} />
            <p>{t("linkLabelsAnswer")}</p>
            <button
              type="button"
              class={styles.action}
              onClick={() => naviguer("/reception", { replace: true })}
            >
              {t("linkInbox")}
            </button>
          </div>
        </Match>
      </Switch>
    </div>
  );
}

function Presentation(props: { principale: BoiteLiee; commencer: () => void }) {
  return (
    <div class={styles.carte}>
      <div class={styles.lettres} aria-hidden="true">
        <Icone nom="nonLu" libelle={t("mailboxesTitle")} />
        <Icone nom="nonLu" libelle={t("mailboxesTitle")} />
        <Icone nom="nonLu" libelle={t("mailboxesTitle")} />
      </div>
      <Titre texte={t("linkTitle")} />
      <p>{t("linkIntro")}</p>
      <dl class={styles.questions}>
        <dt>{t("linkProcess")}</dt>
        <dd>
          {t("linkProcessAnswer")}{" "}
          <strong>
            <bdi>{props.principale.adresse}</bdi>
          </strong>
          .
        </dd>
        <dt>{t("linkLabels")}</dt>
        <dd>
          <EtiquetteCompte boite={props.principale} /> {t("linkLabelsAnswer")}
        </dd>
        <dt>{t("linkSeparate")}</dt>
        <dd>{t("linkSeparateAnswer")}</dd>
        <dt>{t("linkPrivacy")}</dt>
        <dd>{t("linkPrivacyAnswer")}</dd>
        <dt>{t("linkUndo")}</dt>
        <dd>{t("linkUndoAnswer")}</dd>
        <dt>{t("linkLogin")}</dt>
        <dd>
          {t("linkLoginAnswer")}{" "}
          <strong>
            <bdi>{props.principale.adresse}</bdi>
          </strong>
          . {t("linkOnly")}
        </dd>
      </dl>
      <button type="button" class={styles.action} onClick={props.commencer}>
        {t("linkStart")}
      </button>
    </div>
  );
}

// En particulier après la longue FAQ, ramener la nouvelle étape en haut du cadre.
function Titre(props: { texte: string }) {
  let titre!: HTMLHeadingElement;
  onSettled(() => {
    const page = titre.closest("main");
    if (page) page.scrollTop = 0;
    titre.focus({ preventScroll: true });
  });
  return (
    <h1 tabindex="-1" ref={titre}>
      {props.texte}
    </h1>
  );
}

function Coche() {
  return (
    <span aria-hidden="true" class={styles.coche}>
      <Icone nom="coche" libelle={t("linkDone")} />
    </span>
  );
}

function Apercu(props: { boites: BoiteLiee[]; adresse: string }) {
  return (
    <div class={styles.apercu} aria-hidden="true">
      <div class={styles.avatar}>
        <Icone nom="lien" libelle={t("mailboxesTitle")} />
        <Avatar nom={props.adresse} />
      </div>
      <div class={menu.menu}>
        <strong>{t("showMailFrom")}</strong>
        <div class={menu.exemple} aria-current="true">
          <IdentiteMenu adresse={t("allMailboxes")} />
          <span class={menu.coche}>
            <Icone nom="coche" libelle={t("allMailboxes")} />
          </span>
        </div>
        <For each={props.boites}>
          {(boite) => (
            <div class={menu.exemple}>
              <IdentiteMenu boite={boite} adresse={boite.adresse} />
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
