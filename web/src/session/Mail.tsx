import {
  createSignal,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { Bouton } from "../components/Bouton";
import Courrier from "../courrier/Courrier";
import { choisirLangue, langue, memoriserLangue } from "../i18n";
import {
  ApiError,
  fermerSession,
  lireSession,
  onSessionExpired,
  type Session,
} from "../sync";
import {
  APPAREIL,
  appareilDeConfiance,
  type CacheDisque,
  choisirAppareil,
  confirmerAppareil,
  effacerAppareil,
  oublierBoite,
  reprendreAppareil,
  verrouillerAppareil,
} from "../sync/cache";
import { reprendreConfiance } from "../sync/federation";
import {
  boiteDemandee,
  compteCourant,
  confirmerBoite,
  effacerPosition,
  RETRAIT,
  restaurerRetour,
} from "../sync/onglet";
import { oublierAppareil } from "../sync/preferences";
import Login from "./Login";
import { labels } from "./language";
import styles from "./mail.module.css";

const Assistant = lazy(() => import("./installation/Assistant"));

type Page =
  | { kind: "installation" }
  | { kind: "loading" | "offline" }
  | { kind: "login"; expired: boolean }
  | { kind: "inbox"; session: Session; cache?: CacheDisque };

async function sessionDeLOnglet(): Promise<{
  session: Session;
  retire?: number;
}> {
  const demande = compteCourant() || boiteDemandee();
  try {
    return { session: await lireSession(demande) };
  } catch (erreur) {
    if (!demande || !(erreur instanceof ApiError) || erreur.status !== 403)
      throw erreur;
    return { session: await lireSession(), retire: demande };
  }
}

async function oublierPositionRetiree(id?: number) {
  if (id === undefined) return;
  effacerPosition(id);
  confirmerBoite();
  history.replaceState(null, "", "/reception");
  await oublierBoite(id);
}

function affichageRevoque(
  e: StorageEvent,
  session: Session | undefined,
  disque?: CacheDisque,
) {
  if (!session) return false;
  if (e.key === RETRAIT && e.newValue) {
    const id = Number(e.newValue);
    effacerPosition(id);
    return session.account_id === id;
  }
  return e.key === APPAREIL && !disque?.autorise();
}

function echecDeReprise(cause: unknown, session?: Session) {
  if (cause instanceof ApiError && cause.status === 401)
    return cause.code === "installation_requise" ? "installation" : "login";
  return session ? undefined : "offline";
}

export default function Mail() {
  const { invitation, initial } = demarrage();
  const [page, setPage] = createSignal<Page>(initial);
  const text = () => labels[langue()];
  const [closeFailed, setCloseFailed] = createSignal<boolean>();
  let timer: number | undefined;
  let pendingRead: ReturnType<typeof sessionDeLOnglet> | undefined;
  // Au retour du fournisseur d’identité, le choix « Appareil de confiance » de la page de
  // connexion décide du cache, comme après une connexion par secret.
  let confianceFederee = reprendreConfiance();

  function login(expired: boolean) {
    pendingRead = undefined;
    confirmerBoite();
    window.clearTimeout(timer);
    void verrouillerAppareil();
    setPage({ kind: "login", expired });
  }

  function checkDeadline(session: Session) {
    const remaining = session.expires_at * 1000 - Date.now();
    if (remaining <= 0) login(true);
    else
      timer = window.setTimeout(
        () => checkDeadline(session),
        Math.min(remaining, 2_147_483_647),
      );
  }

  function inbox(session: Session, cache?: CacheDisque) {
    pendingRead = undefined;
    window.clearTimeout(timer);
    setCloseFailed(false);
    confirmerBoite(session.account_id);
    restaurerRetour(session.account_id);
    setPage({ kind: "inbox", session, cache });
    checkDeadline(session);
  }

  async function restore() {
    const attempt = sessionDeLOnglet();
    pendingRead = attempt;
    try {
      const { session, retire } = await attempt;
      if (attempt !== pendingRead) return;
      await oublierPositionRetiree(retire);
      if (attempt !== pendingRead) return;
      const precedente = activeSession();
      if (changementSession(precedente, session)) setPage({ kind: "loading" });
      const confiance = confianceFederee;
      confianceFederee = undefined;
      const cache =
        confiance === undefined
          ? await confirmerAppareil(session)
          : await choisirAppareil(session, confiance);
      if (attempt === pendingRead) inbox(session, cache);
    } catch (cause) {
      if (attempt !== pendingRead) return;
      const suite = echecDeReprise(cause, activeSession());
      if (suite === "login") login(false);
      else if (suite) setPage({ kind: suite });
    }
  }

  onSettled(() => {
    const unsubscribe = onSessionExpired(() => {
      if (page().kind === "inbox") login(true);
    });
    const revalidate = () => {
      if (page().kind === "inbox") void restore();
    };
    const stockage = (e: StorageEvent) => {
      if (affichageRevoque(e, activeSession(), cacheDisque())) {
        setPage({ kind: "loading" });
        void restore();
      }
    };
    window.addEventListener("storage", stockage);
    window.addEventListener("online", revalidate);
    window.addEventListener("focus", revalidate);
    window.addEventListener("pageshow", revalidate);
    let present = true;
    if (invitation === null)
      void reprendreAppareil(boiteDemandee()).then((copie) => {
        if (!present) return;
        if (copie) inbox(copie.session, copie.cache);
        void restore();
      });
    return () => {
      present = false;
      pendingRead = undefined;
      window.clearTimeout(timer);
      window.removeEventListener("storage", stockage);
      window.removeEventListener("online", revalidate);
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("pageshow", revalidate);
      unsubscribe();
    };
  });

  async function close(button: HTMLButtonElement) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      // Un appareil partagé oublie aussi la langue et l’apparence de la boîte.
      const partage = !appareilDeConfiance();
      await fermerSession();
      await effacerAppareil();
      if (partage) oublierAppareil();
      effacerPosition();
      login(false);
    } catch {
      setCloseFailed(true);
      button.disabled = false;
    }
  }

  const loginPage = () => {
    const p = page();
    return p.kind === "login" && p;
  };
  const cacheDisque = () => {
    const p = page();
    return p.kind === "inbox" ? p.cache : undefined;
  };
  const activeSession = () => {
    const p = page();
    return p.kind === "inbox" ? p.session : undefined;
  };
  return (
    <Show
      when={activeSession()}
      fallback={
        <Show
          when={page().kind !== "installation"}
          fallback={
            <Loading fallback={<p role="status">{text().loading}</p>}>
              <Assistant
                invitation={invitation}
                ouvrir={(session) => {
                  history.replaceState(null, "", "/reception");
                  void choisirAppareil(session, false).then(() =>
                    inbox(session),
                  );
                }}
              />
            </Loading>
          }
        >
          <main class={styles.page}>
            <section class={styles.card}>
              <header class={styles.header}>
                <span class={styles.brand}>Pli</span>
                <label class={styles.language}>
                  {text().language}
                  <select
                    value={langue()}
                    onChange={(e) => {
                      const value =
                        e.currentTarget.value === "en" ? "en" : "fr";
                      choisirLangue(value);
                      memoriserLangue(value);
                    }}
                  >
                    <option value="fr" lang="fr">
                      Français
                    </option>
                    <option value="en" lang="en">
                      English
                    </option>
                  </select>
                </label>
              </header>
              <Switch fallback={<p role="status">{text().loading}</p>}>
                <Match when={loginPage()} keyed>
                  {(p) => (
                    <Login
                      text={text()}
                      expired={p.expired}
                      onOpen={(s, confiance) => {
                        void choisirAppareil(s, confiance).then((cache) =>
                          inbox(s, cache),
                        );
                      }}
                    />
                  )}
                </Match>
                <Match when={page().kind === "offline"}>
                  <p role="alert">{text().offline}</p>
                  <Bouton type="button" onClick={() => void restore()}>
                    {text().retry}
                  </Bouton>
                </Match>
              </Switch>
            </section>
          </main>
        </Show>
      }
    >
      {(session) => (
        <Show when={cacheDisque()?.espace || session().account_id} keyed>
          {(_portee) => (
            <Courrier
              compte={session().account_id}
              disque={cacheDisque()}
              adresse={session().address}
              plusieurs={session().plusieurs_boites}
              aReconnecter={session().a_reconnecter}
              lettreRecyclage={session().lettreRecyclage}
              textes={text()}
              fermer={close}
              echec={Boolean(closeFailed())}
            />
          )}
        </Show>
      )}
    </Show>
  );
}

function demarrage(): { invitation: string | null; initial: Page } {
  const invitation = new URLSearchParams(location.hash.slice(1)).get(
    "invitation",
  );
  if (invitation !== null) history.replaceState(null, "", "/");
  return {
    invitation,
    initial: {
      kind: invitation === null ? "loading" : "installation",
    },
  };
}

function changementSession(precedente: Session | undefined, session: Session) {
  return (
    precedente &&
    (precedente.account_id !== session.account_id ||
      precedente.contexte !== session.contexte)
  );
}
