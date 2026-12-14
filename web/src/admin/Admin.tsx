import { createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import layout from "../App.module.css";
import {
  type AccountRef,
  type Catalog,
  deactivateServer,
  listAffectedAccounts,
  listServers,
  type Diagnostic as Report,
  type Server,
} from "../sync";
import styles from "./admin.module.css";
import Diagnostic from "./Diagnostic";
import Exploitation from "./Exploitation";
import { messageErreur } from "./erreur";
import { ReglagesFederation } from "./Federation";
import { ReglagesIntegrations } from "./Integrations";
import Journal from "./Journal";
import ProfileForm from "./ProfileForm";
import { ReglagesInstanceForm } from "./ReglagesInstance";

interface Session {
  token: string;
  catalog: Catalog;
}

function Access(props: { onOpen: (session: Session) => void }) {
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  async function open(form: HTMLFormElement) {
    if (busy()) return;
    const token = String(new FormData(form).get("token"));
    setError("");
    setBusy(true);
    try {
      props.onOpen({ token, catalog: await listServers(token) });
    } catch (cause) {
      setError(messageErreur(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void open(event.currentTarget);
      }}
    >
      <h2>Accès administrateur</h2>
      <label>
        Jeton d’administration{" "}
        <input name="token" type="password" autocomplete="off" required />
      </label>
      <button type="submit" disabled={busy()}>
        Ouvrir l’administration
      </button>
      <p role="status">{error()}</p>
    </form>
  );
}

type Editor = { kind: "create" } | { kind: "edit"; server: Server };

/** Désactivation en attente de confirmation, avec les comptes qu’elle coupe. */
interface Deactivation {
  server: Server;
  accounts: AccountRef[];
  changed: boolean;
}

function ConfirmDeactivation(props: {
  deactivation: Deactivation;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  let boite!: HTMLDialogElement;
  // Modale : le focus y reste, Échap annule, et la fermeture rend le focus à la commande.
  onSettled(() => {
    const origine = document.activeElement as HTMLElement | null;
    boite.showModal();
    return () => {
      if (boite.open) boite.close();
      origine?.focus({ preventScroll: true });
    };
  });
  return (
    <dialog
      ref={boite}
      role="alertdialog"
      aria-labelledby="titre-desactivation"
      class={styles.confirmation}
      onCancel={(e) => {
        e.preventDefault();
        props.onCancel();
      }}
    >
      <h3 id="titre-desactivation">
        Désactiver « {props.deactivation.server.name} » ?
      </h3>
      <Show when={props.deactivation.changed}>
        <p>
          Les comptes du profil ont changé. Vérifiez la liste avant de
          confirmer.
        </p>
      </Show>
      <Show
        when={props.deactivation.accounts.length}
        fallback={<p>Aucun compte n’utilise ce profil.</p>}
      >
        <p>Ces comptes ne pourront plus se synchroniser ni se connecter :</p>
        <ul aria-label="Comptes concernés">
          <For each={props.deactivation.accounts}>
            {(account) => (
              <li>
                Compte n° {account.id} · {account.adresse}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class={styles.actions}>
        <button
          type="button"
          ref={(bouton) => queueMicrotask(() => bouton.focus())}
          onClick={() => props.onConfirm()}
        >
          Désactiver le profil
        </button>
        <button
          type="button"
          class={styles.secondary}
          onClick={() => props.onCancel()}
        >
          Annuler
        </button>
      </div>
    </dialog>
  );
}

function Servers(props: { session: Session }) {
  const [servers, setServers] = createSignal(
    () => props.session.catalog.servers,
  );
  const [editor, setEditor] = createSignal<Editor>();
  const [saved, setSaved] = createSignal<Report>();
  const [deactivation, setDeactivation] = createSignal<Deactivation>();
  const [notice, setNotice] = createSignal("");

  function open(edit: Editor) {
    setSaved(undefined);
    setNotice("");
    setEditor(edit);
  }
  function replace(server: Server) {
    setServers((previous) =>
      [...previous.filter((p) => p.id !== server.id), server].sort(
        (a, b) => a.id - b.id,
      ),
    );
  }
  function savedProfile(server: Server, report: Report) {
    replace(server);
    setSaved(report);
    setEditor(undefined);
  }
  async function askDeactivation(server: Server) {
    setSaved(undefined);
    setNotice("");
    try {
      const accounts = await listAffectedAccounts(
        props.session.token,
        server.id,
      );
      setDeactivation({ server, accounts, changed: false });
    } catch (cause) {
      setNotice(messageErreur(cause));
    }
  }
  async function confirmDeactivation(current: Deactivation) {
    try {
      const issue = await deactivateServer(
        props.session.token,
        current.server.id,
        current.accounts.map((account) => account.id),
      );
      if (issue.kind === "confirm") {
        setDeactivation({
          ...current,
          accounts: issue.accounts,
          changed: true,
        });
        return;
      }
      replace(issue.server);
      setDeactivation(undefined);
      setNotice(`Profil « ${issue.server.name} » désactivé.`);
    } catch (cause) {
      setDeactivation(undefined);
      setNotice(messageErreur(cause));
    }
  }
  const active = () => servers().filter((server) => server.active).length;
  return (
    <Show
      when={editor()}
      keyed
      fallback={
        <>
          <h2>Serveurs de messagerie</h2>
          <Show
            when={servers().length}
            fallback={<p>Aucun serveur configuré.</p>}
          >
            <p>
              {active()} {active() > 1 ? "profils actifs" : "profil actif"} sur{" "}
              {servers().length}
            </p>
            <ul class={styles.servers}>
              <For each={servers()}>
                {(server) => (
                  <li>
                    <div>
                      <strong>{server.name}</strong> ·{" "}
                      {server.active ? "Actif" : "Inactif"}
                      <div>
                        {[server.imap.host, ...server.domains].join(" · ")}
                      </div>
                    </div>
                    <div class={styles.actions}>
                      <button
                        class={styles.secondary}
                        type="button"
                        aria-label={`Modifier ${server.name}`}
                        onClick={() => open({ kind: "edit", server })}
                      >
                        Modifier
                      </button>
                      <Show when={server.active}>
                        <button
                          class={styles.secondary}
                          type="button"
                          aria-label={`Désactiver ${server.name}`}
                          onClick={() => void askDeactivation(server)}
                        >
                          Désactiver
                        </button>
                      </Show>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={deactivation()} keyed>
            {(current) => (
              <ConfirmDeactivation
                deactivation={current}
                onConfirm={() => void confirmDeactivation(current)}
                onCancel={() => setDeactivation(undefined)}
              />
            )}
          </Show>
          <p role="status">{notice()}</p>
          <button type="button" onClick={() => open({ kind: "create" })}>
            Ajouter un serveur
          </button>
          <div aria-live="polite">
            <Show when={saved()} keyed>
              {(report) => (
                <>
                  <p>Profil enregistré.</p>
                  <Diagnostic report={report} />
                </>
              )}
            </Show>
          </div>
        </>
      }
    >
      {(edit) => (
        <ProfileForm
          token={props.session.token}
          presets={props.session.catalog.presets}
          server={edit.kind === "edit" ? edit.server : undefined}
          onSaved={savedProfile}
          onCancel={() => setEditor(undefined)}
        />
      )}
    </Show>
  );
}

type Section = "servers" | "settings" | "operations" | "logs";
const SECTIONS: [Section, string][] = [
  ["servers", "Serveurs"],
  ["settings", "Réglages"],
  ["operations", "Exploitation"],
  ["logs", "Journal"],
];

function Console(props: { session: Session; onClose: () => void }) {
  const [section, setSection] = createSignal<Section>("servers");
  return (
    <>
      <nav aria-label="Sections de l’administration" class={styles.actions}>
        <For each={SECTIONS}>
          {([key, label]) => (
            <button
              type="button"
              class={styles.secondary}
              aria-pressed={section() === key ? "true" : "false"}
              onClick={() => setSection(key)}
            >
              {label}
            </button>
          )}
        </For>
      </nav>
      <Switch>
        <Match when={section() === "servers"}>
          <Servers session={props.session} />
        </Match>
        <Match when={section() === "settings"}>
          <ReglagesInstanceForm token={props.session.token} />
          <ReglagesIntegrations token={props.session.token} />
          <ReglagesFederation token={props.session.token} />
        </Match>
        <Match when={section() === "operations"}>
          <Exploitation token={props.session.token} />
        </Match>
        <Match when={section() === "logs"}>
          <Journal token={props.session.token} />
        </Match>
      </Switch>
      <button type="button" class={styles.secondary} onClick={props.onClose}>
        Fermer l’administration
      </button>
    </>
  );
}

export default function Admin() {
  document.title = "Pli · Administration";
  const [session, setSession] = createSignal<Session>();
  return (
    <main class={layout.page}>
      <h1 class={layout.brand}>Administration de Pli</h1>
      <section class={`${layout.panel} ${styles.panel}`}>
        <Show when={session()} keyed fallback={<Access onOpen={setSession} />}>
          {(current) => (
            <Console session={current} onClose={() => setSession(undefined)} />
          )}
        </Show>
      </section>
    </main>
  );
}
