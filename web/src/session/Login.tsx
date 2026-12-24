import { createSignal, onSettled, Show } from "solid-js";
import { Bouton } from "../components/Bouton";
import { ApiError, ouvrirSession, type Session } from "../sync";
import {
  type AnnonceFederation,
  abandonnerRattachement,
  adresseConnexion,
  type IssueFederation,
  lireFederation,
  noterConfiance,
  prendreIssue,
} from "../sync/federation";
import type { Labels } from "./language";
import styles from "./mail.module.css";

/** Ce que la page dit d’un retour du fournisseur d’identité. */
const ISSUES: Partial<Record<IssueFederation, keyof Labels>> = {
  refusee: "federationRefused",
  deja_liee: "federationRefused",
  inconnue: "federationUnknown",
  annulee: "federationCancelled",
  indisponible: "federationUnavailable",
};

/** Le fournisseur d’identité, remplaçable dans les tests. */
export interface AccesFederation {
  lire: () => Promise<AnnonceFederation>;
  abandonner: () => Promise<void>;
}

const federation: AccesFederation = {
  lire: lireFederation,
  abandonner: abandonnerRattachement,
};

export default function Login(props: {
  text: Labels;
  expired: boolean;
  onOpen: (session: Session, confiance: boolean) => void;
  federation?: AccesFederation;
}) {
  const acces = props.federation ?? federation;
  const [error, setError] = createSignal<
    "invalid" | "offline" | "federationPrimary"
  >();
  const [annonce, garder] = createSignal<AnnonceFederation>({});
  const issue = prendreIssue();
  const messageIssue = issue && ISSUES[issue];
  let password!: HTMLInputElement;
  let button!: HTMLButtonElement;
  // La case se lit au moment d’agir : Solid n’applique un signal écrit qu’au rendu suivant.
  let caseConfiance!: HTMLInputElement;

  function relire() {
    // Sans fournisseur joignable, la page reste celle d’une connexion par secret.
    acces
      .lire()
      .then(garder)
      .catch(() => garder({}));
  }
  onSettled(relire);

  async function submit(form: HTMLFormElement) {
    // Deux événements Entrée peuvent arriver avant le prochain rendu de Solid.
    if (button.disabled) return;
    button.disabled = true;
    setError(undefined);
    const data = new FormData(form);
    const confiance = data.has("confiance");
    try {
      props.onOpen(
        await ouvrirSession(
          String(data.get("address")).trim(),
          password.value,
          confiance,
        ),
        confiance,
      );
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : undefined;
      const invalid = cause instanceof ApiError && cause.status === 401;
      setError(
        code === "rattachement_principal"
          ? "federationPrimary"
          : invalid
            ? "invalid"
            : "offline",
      );
      button.disabled = false;
      if (invalid) {
        password.value = "";
        password.focus();
      } else button.focus();
    }
  }

  async function abandonner() {
    await acces.abandonner().catch(() => undefined);
    relire();
  }

  return (
    <form
      class={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <h1>{props.text.title}</h1>
      <Show when={props.expired}>
        <p role="status">{props.text.expired}</p>
      </Show>
      <Show when={messageIssue} keyed>
        {(cle) => (
          <p role={issue === "annulee" ? "status" : "alert"}>
            {props.text[cle]}
          </p>
        )}
      </Show>
      <Show when={annonce().fournisseur?.attente} keyed>
        {(identite) => (
          <div class={styles.attente} role="status">
            <p>
              {props.text.federationPending} <strong>{identite}</strong>
            </p>
            <p>{props.text.federationPendingHelp}</p>
            <button type="button" onClick={() => void abandonner()}>
              {props.text.federationCancelPending}
            </button>
          </div>
        )}
      </Show>
      <Show
        when={!annonce().fournisseur?.attente && annonce().fournisseur}
        keyed
      >
        {(fournisseur) => (
          <>
            <a
              class={styles.federation}
              href={adresseConnexion(false)}
              onClick={(e) => {
                const confiance = caseConfiance.checked;
                e.currentTarget.href = adresseConnexion(confiance);
                noterConfiance(confiance);
              }}
            >
              {props.text.federated} {fournisseur.libelle}
            </a>
            <p class={styles.ou}>{props.text.federationOr}</p>
          </>
        )}
      </Show>
      <label>
        {props.text.address}
        <input
          name="address"
          type="email"
          autocomplete="username"
          autocapitalize="none"
          spellcheck="false"
          required
        />
      </label>
      <label>
        {props.text.password}
        <input
          ref={password}
          name="password"
          type="password"
          autocomplete="current-password"
          required
        />
      </label>
      <div>
        <label class={styles.confiance}>
          <input
            ref={caseConfiance}
            name="confiance"
            type="checkbox"
            aria-describedby="aide-confiance"
          />
          {props.text.trusted}
        </label>
        <p id="aide-confiance" class={styles.aideConfiance}>
          {props.text.trustedHint}
        </p>
      </div>
      <Show when={error()} keyed>
        {(reason) => <p role="alert">{props.text[reason]}</p>}
      </Show>
      <Bouton
        ref={(element) => {
          button = element;
        }}
        type="submit"
      >
        {props.text.open}
      </Bouton>
    </form>
  );
}
