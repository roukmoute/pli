import { createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { ApiError } from "../sync/api";
import {
  type FournisseurIdentite,
  readFederation,
  removeFederation,
  saveFederation,
} from "../sync/servers";
import styles from "./admin.module.css";

/** Le fournisseur d’identité vu de l’administration, remplaçable dans les tests. */
export interface AccesFederationAdmin {
  lire: typeof readFederation;
  enregistrer: typeof saveFederation;
  retirer: typeof removeFederation;
}

const acces: AccesFederationAdmin = {
  lire: readFederation,
  enregistrer: saveFederation,
  retirer: removeFederation,
};

const champ = (donnees: FormData, nom: string) =>
  String(donnees.get(nom) ?? "").trim();

/**
 * Connexion fédérée de l’instance : un fournisseur OpenID Connect, son secret client et la
 * politique d’une identité inconnue. Le secret ne revient jamais du serveur.
 */
export function ReglagesFederation(props: {
  token: string;
  acces?: AccesFederationAdmin;
}) {
  const federation = props.acces ?? acces;
  const [fournisseur, garder] = createSignal<FournisseurIdentite | null>();
  const [issue, annoncer] = createSignal<"" | "enregistre" | "retire">("");
  const [erreur, signaler] = createSignal("");
  const [occupe, occuper] = createSignal(false);
  onSettled(() => {
    federation
      .lire(props.token)
      .then((vue) => garder(vue.fournisseur))
      .catch(() => signaler(t("adminFederationFailed")));
  });
  async function agir(
    operation: () => Promise<FournisseurIdentite | null>,
    fait: "enregistre" | "retire",
  ) {
    occuper(true);
    annoncer("");
    signaler("");
    try {
      garder(await operation());
      annoncer(fait);
    } catch (cause) {
      signaler(
        cause instanceof ApiError ? cause.message : t("adminFederationError"),
      );
    } finally {
      occuper(false);
    }
  }
  function enregistrer(form: HTMLFormElement) {
    const donnees = new FormData(form);
    const secret = String(donnees.get("secret") ?? "");
    const reglage = {
      emetteur: champ(donnees, "emetteur"),
      client: champ(donnees, "client"),
      libelle: champ(donnees, "libelle"),
      retour: champ(donnees, "retour"),
      creation: donnees.get("politique") === "creation",
      ...(secret && { secret }),
    };
    return agir(async () => {
      const vue = await federation.enregistrer(props.token, reglage);
      const champSecret = form.querySelector<HTMLInputElement>("[name=secret]");
      if (champSecret) champSecret.value = "";
      return vue.fournisseur;
    }, "enregistre");
  }
  const retourParDefaut = () => `${location.origin}/api/v1/federation/retour`;
  // Sans fournisseur réglé, une identité inconnue est refusée.
  const creation = () => fournisseur()?.creation === true;
  return (
    <form
      class={styles.integrations}
      onSubmit={(e) => {
        e.preventDefault();
        void enregistrer(e.currentTarget);
      }}
    >
      <fieldset class={styles.integrations} disabled={occupe()}>
        <legend>{t("adminFederation")}</legend>
        <Show when={fournisseur() !== undefined}>
          <label class={styles.champ}>
            {t("adminFederationLabel")}
            <input
              name="libelle"
              required
              maxlength="40"
              value={fournisseur()?.libelle ?? ""}
            />
          </label>
          <label class={styles.champ}>
            {t("adminFederationIssuer")}
            <input
              name="emetteur"
              type="url"
              required
              value={fournisseur()?.emetteur ?? ""}
            />
          </label>
          <label class={styles.champ}>
            {t("adminFederationClient")}
            <input
              name="client"
              required
              autocomplete="off"
              value={fournisseur()?.client ?? ""}
            />
          </label>
          <label class={styles.champ}>
            {t("adminFederationSecret")}
            <input
              name="secret"
              type="password"
              autocomplete="new-password"
              required={!fournisseur()}
            />
          </label>
          <Show when={fournisseur()}>
            <p>{t("adminFederationSecretKept")}</p>
          </Show>
          <label class={styles.champ}>
            {t("adminFederationReturn")}
            <input
              name="retour"
              type="url"
              required
              value={fournisseur()?.retour ?? retourParDefaut()}
            />
          </label>
          <fieldset>
            <legend>{t("adminFederationPolicy")}</legend>
            <label>
              <input
                type="radio"
                name="politique"
                value="creation"
                checked={creation()}
              />
              {t("adminFederationCreate")}
            </label>
            <label>
              <input
                type="radio"
                name="politique"
                value="refus"
                checked={!creation()}
              />
              {t("adminFederationRefuse")}
            </label>
          </fieldset>
          <button type="submit">{t("adminFederationSave")}</button>
          <Show when={fournisseur()}>
            <button
              type="button"
              onClick={() =>
                void agir(async () => {
                  await federation.retirer(props.token);
                  return null;
                }, "retire")
              }
            >
              {t("adminFederationRemove")}
            </button>
          </Show>
        </Show>
        <Show when={issue()} keyed>
          {(fait) => (
            <p role="status">
              {t(
                fait === "retire"
                  ? "adminFederationRemoved"
                  : "adminFederationSaved",
              )}
            </p>
          )}
        </Show>
        <Show when={erreur()}>
          <p role="alert">{erreur()}</p>
        </Show>
      </fieldset>
    </form>
  );
}
