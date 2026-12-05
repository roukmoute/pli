import { createSignal, Match, onSettled, Show, Switch } from "solid-js";
import { Bouton } from "../components/Bouton";
import Courrier from "../courrier/Courrier";
import {
  ApiError,
  fermerSession,
  lireSession,
  onSessionExpired,
  type Session,
} from "../sync";
import {
  APPAREIL,
  type CacheDisque,
  choisirAppareil,
  confirmerAppareil,
  effacerAppareil,
  oublierBoite,
  reprendreAppareil,
  verrouillerAppareil,
} from "../sync/cache";
import {
  boiteDemandee,
  compteCourant,
  confirmerBoite,
  effacerPosition,
  pagePrecedente,
  RETRAIT,
} from "../sync/onglet";
import Login from "./Login";
import { type Language, labels } from "./language";
import styles from "./mail.module.css";

type Page =
  | { kind: "loading" | "offline" }
  | { kind: "login"; expired: boolean }
  | { kind: "inbox"; session: Session; cache?: CacheDisque };

export default function Mail() {
  const [page, setPage] = createSignal<Page>({ kind: "loading" });
  const [language, setLanguage] = createSignal<Language>("fr");
  const text = () => labels[language()];
  const [closeFailed, setCloseFailed] = createSignal<boolean>();
  let timer: number | undefined;
  let pendingRead: Promise<Session> | undefined;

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
    setPage({ kind: "inbox", session, cache });
    if (
      new URL(location.href).searchParams.get("boite") ===
      String(session.account_id)
    ) {
      const page = pagePrecedente(session.account_id);
      if (page.chemin === location.pathname && page.retour)
        history.replaceState({ ...history.state, retour: page.retour }, "");
    }
    checkDeadline(session);
  }

  async function restore() {
    const compte = compteCourant() ?? boiteDemandee();
    const attempt = lireSession(compte).catch(async (erreur) => {
      if (!compte || !(erreur instanceof ApiError) || erreur.status !== 403)
        throw erreur;
      await oublierBoite(compte);
      effacerPosition(compte);
      confirmerBoite();
      history.replaceState(null, "", "/reception");
      return lireSession();
    });
    pendingRead = attempt;
    try {
      const session = await attempt;
      if (attempt !== pendingRead) return;
      const precedente = activeSession();
      if (
        precedente &&
        (precedente.account_id !== session.account_id ||
          precedente.contexte !== session.contexte)
      )
        setPage({ kind: "loading" });
      const cache = await confirmerAppareil(session);
      if (attempt === pendingRead) inbox(session, cache);
    } catch (cause) {
      if (attempt !== pendingRead) return;
      if (cause instanceof ApiError && cause.status === 401) login(false);
      else if (!activeSession()) setPage({ kind: "offline" });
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
      const session = activeSession();
      if (!session) return;
      if (e.key === RETRAIT && e.newValue) {
        const retire = Number(e.newValue);
        effacerPosition(retire);
        if (session.account_id !== retire) return;
      } else if (e.key !== APPAREIL || cacheDisque()?.autorise()) return;
      setPage({ kind: "loading" });
      void restore();
    };
    window.addEventListener("storage", stockage);
    window.addEventListener("online", revalidate);
    window.addEventListener("focus", revalidate);
    window.addEventListener("pageshow", revalidate);
    let present = true;
    void reprendreAppareil().then((copie) => {
      if (!present) return;
      const demande = boiteDemandee();
      if (copie && (!demande || demande === copie.session.account_id))
        inbox(copie.session, copie.cache);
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
      await fermerSession();
      await effacerAppareil();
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
        <main class={styles.page}>
          <section class={styles.card}>
            <header class={styles.header}>
              <span class={styles.brand}>Pli</span>
              <label class={styles.language}>
                {text().language}
                <select
                  value={language()}
                  onChange={(e) => {
                    const value = e.currentTarget.value === "en" ? "en" : "fr";
                    document.documentElement.lang = value;
                    setLanguage(value);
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
      }
    >
      {(session) => (
        <Show when={cacheDisque()?.espace || session().account_id} keyed>
          {(_portee) => (
            <Courrier
              compte={session().account_id}
              disque={cacheDisque()}
              adresse={session().address}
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
