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
import { PremierAcces } from "./PremierAcces";

const Assistant = lazy(() => import("./installation/Assistant"));

type Page =
  | { kind: "installation" }
  | { kind: "loading" | "offline" }
  | { kind: "login"; expired: boolean }
  | { kind: "inbox"; session: Session; cache?: CacheDisque };

async function sessionDeLOnglet(activite: boolean): Promise<{
  session: Session;
  retire?: number;
}> {
  const demande = compteCourant() || boiteDemandee();
  try {
    return { session: await lireSession(demande, activite) };
  } catch (erreur) {
    if (!demande || !(erreur instanceof ApiError) || erreur.status !== 403)
      throw erreur;
    return { session: await lireSession(undefined, activite), retire: demande };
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

function suiviDeSession(
  ouverte: () => boolean,
  lecture: () => boolean,
  visiter: () => void,
  verifierEcheance: () => void,
) {
  let timer: number | undefined;
  let prochainSignal = Number.POSITIVE_INFINITY;
  const retour = () => {
    if (ouverte()) visiter();
  };
  const visible = () => {
    if (!document.hidden && !lecture()) retour();
  };
  // Aucun minuteur d’entretien. Les événements du flux de courrier et les
  // synchronisations en arrière-plan ne sont pas des gestes de l’utilisateur.
  const geste = () => {
    if (
      Date.now() < prochainSignal ||
      document.hidden ||
      lecture() ||
      !ouverte()
    )
      return;
    prochainSignal = Date.now() + 10_000;
    visiter();
  };
  const gestes = ["pointerdown", "keydown", "wheel", "input"] as const;
  function ecouter() {
    for (const nom of gestes)
      window.addEventListener(nom, geste, { capture: true, passive: true });
    window.addEventListener("focus", retour);
    window.addEventListener("pageshow", retour);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", retour);
      window.removeEventListener("pageshow", retour);
      document.removeEventListener("visibilitychange", visible);
      for (const nom of gestes) window.removeEventListener(nom, geste, true);
    };
  }

  function programmerControle(fin: number, reste: number) {
    if (reste <= 0) verifierEcheance();
    else
      timer = window.setTimeout(
        () => programmerControle(fin, fin - Date.now()),
        Math.min(reste, 2_147_483_647),
      );
  }

  function arreter() {
    window.clearTimeout(timer);
  }

  function programmer(session: Session) {
    const maintenant = Date.now();
    const fin = session.expires_at * 1000;
    const reste = fin - maintenant;
    if (reste <= 0) return false;
    prochainSignal = maintenant + Math.min(300_000, reste / 3);
    arreter();
    programmerControle(fin, reste);
    return true;
  }
  return { ecouter, arreter, programmer };
}

export default function Mail() {
  const { invitation, initial } = demarrage();
  const [page, setPage] = createSignal<Page>(initial);
  const text = () => labels[langue()];
  const [closeFailed, setCloseFailed] = createSignal<boolean>();
  const suivi = suiviDeSession(
    () => Boolean(activeSession()),
    () => Boolean(pendingRead),
    () => void restore("visite"),
    () => {
      // Un autre onglet peut avoir prolongé le cookie depuis notre dernière lecture.
      // Masquer le courrier jusqu’à confirmation, sans prolonger une session inactive.
      setPage({ kind: "loading" });
      void restore("echeance");
    },
  );
  let pendingRead: ReturnType<typeof sessionDeLOnglet> | undefined;
  // Au retour du fournisseur d’identité, le choix « Appareil de confiance » de la page de
  // connexion décide du cache, comme après une connexion par secret.
  let confianceFederee = reprendreConfiance();

  function login(expired: boolean) {
    pendingRead = undefined;
    confirmerBoite();
    suivi.arreter();
    void verrouillerAppareil();
    setPage({ kind: "login", expired });
  }

  function inbox(session: Session, cache?: CacheDisque) {
    if (!suivi.programmer(session)) return login(true);
    pendingRead = undefined;
    setCloseFailed(false);
    confirmerBoite(session.account_id);
    restaurerRetour(session.account_id);
    setPage({ kind: "inbox", session, cache });
  }

  async function restore(
    motif: "visite" | "controle" | "echeance" = "controle",
  ) {
    const attempt = sessionDeLOnglet(motif === "visite" && !document.hidden);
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
      pendingRead = undefined;
      if (motif === "echeance") return login(true);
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
    const arreter = suivi.ecouter();
    const stockage = (e: StorageEvent) => {
      if (affichageRevoque(e, activeSession(), cacheDisque())) {
        setPage({ kind: "loading" });
        void restore();
      }
    };
    window.addEventListener("storage", stockage);
    window.addEventListener("online", revalidate);
    let present = true;
    if (invitation === null)
      void reprendreAppareil(boiteDemandee()).then((copie) => {
        if (!present) return;
        // Une visite en cache peut déjà avoir été terminée sur un autre appareil.
        if (copie && copie.session.bienvenue !== "visite")
          inbox(copie.session, copie.cache);
        void restore("visite");
      });
    return () => {
      present = false;
      pendingRead = undefined;
      suivi.arreter();
      window.removeEventListener("storage", stockage);
      window.removeEventListener("online", revalidate);
      arreter();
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
            <PremierAcces
              session={session()}
              attente={text().loading}
              cache={cacheDisque()}
            >
              {(lettres, actualiser) => (
                <Courrier
                  conseils={lettres()}
                  actualiserConseils={actualiser}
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
            </PremierAcces>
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
      // Le dernier segment est l’échéance. Son renouvellement doit conserver
      // la vue courante, le fil ouvert et la rédaction en cours.
      precedente.contexte?.replace(/\.\d+$/, "") !==
        session.contexte?.replace(/\.\d+$/, ""))
  );
}
