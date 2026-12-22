import { createSignal, onSettled, Show } from "solid-js";
import { ApiError, request } from "../../sync/api";
import { lireReponse, type Session } from "../../sync/session";
import styles from "./assistant.module.css";
import Etapes from "./Etapes";
import Serveur, { parametres } from "./Serveur";
import { explication, texte } from "./textes";

interface Etat {
  premiere: boolean;
  adresse: string | null;
  banc: boolean;
  code_requis: boolean;
}

type Etape = "bienvenue" | "code" | "nom" | "adresse" | "imap" | "smtp";
type Options = {
  invitation: string | null;
  ouvrir: (session: Session) => void;
};

export default function Assistant(props: Options) {
  const [etat, recevoir] = createSignal<Etat>();
  const [erreur, signaler] = createSignal("");
  onSettled(() => {
    void request("/installation/etat", "POST", { invitation: props.invitation })
      .then((r) => r.json())
      .then((reponse: Etat) => {
        if (reponse.premiere || reponse.adresse) recevoir(reponse);
        else signaler(texte().refus);
      })
      .catch((e) => signaler(explication(e)));
  });
  return (
    <main class={styles.ecran}>
      <div class={styles.logo}>
        <svg
          aria-hidden="true"
          viewBox="0 0 42 36"
          stroke="currentColor"
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
        >
          <rect x="4" y="6" width="34" height="24" rx="4" />
          <path d="M6 9 21 21 36 9M6 28l10-10m20 10L26 18" />
        </svg>
        Pli
      </div>
      <Show
        when={etat()}
        keyed
        fallback={
          <Show
            when={erreur()}
            fallback={<p role="status">{texte().chargement}</p>}
          >
            <p role="alert">{erreur()}</p>
            <a href="/">{texte().connexion}</a>
          </Show>
        }
      >
        {(s) => <Parcours {...props} etat={s} />}
      </Show>
    </main>
  );
}

function Parcours(props: Options & { etat: Etat }) {
  const etapes = sequence(props.etat);
  const [etape, afficher] = createSignal<Etape>("bienvenue");
  const [erreur, signaler] = createSignal("");
  const [occupe, attendre] = createSignal(false);
  const [termine, fermer] = createSignal(false);
  const valeurs = {
    nom: "",
    adresse: props.etat.adresse ?? "",
    code: "",
    ...parametres(props.etat.banc),
  };
  let formulaire!: HTMLFormElement;
  let enCours = false;
  function aller(etape: Etape, message = "") {
    signaler(message);
    afficher(etape);
    requestAnimationFrame(() => {
      if (!formulaire?.querySelector("input:focus,select:focus"))
        formulaire?.querySelector<HTMLInputElement>("input")?.focus();
    });
  }
  function corriger(e: unknown) {
    const code = e instanceof ApiError ? e.code : "";
    if (["compte_cree", "installation_fermee", "deja_connecte"].includes(code))
      fermer(true);
    const retour =
      code === "imap_refuse"
        ? "imap"
        : code === "code_invalide"
          ? "code"
          : "smtp";
    aller(retour, explication(e));
  }
  async function enregistrer() {
    enCours = true;
    attendre(true);
    const {
      nom,
      adresse,
      secret,
      imap,
      smtp,
      login,
      motDePasse,
      distinct,
      code,
    } = valeurs;
    try {
      const session = await lireReponse(
        await request("/installation", "POST", {
          invitation: props.invitation,
          nom,
          adresse,
          secret,
          imap,
          smtp,
          code,
          envoi: distinct ? { identifiant: login, secret: motDePasse } : null,
        }),
      );
      props.ouvrir(session);
    } catch (e) {
      enCours = false;
      attendre(false);
      corriger(e);
    }
  }
  function suivant() {
    if (enCours) return;
    const champ = formulaire.querySelector<HTMLInputElement>(
      "input:invalid, select:invalid",
    );
    if (champ || (etape() === "nom" && !valeurs.nom)) {
      const message =
        etape() === "nom"
          ? texte().sansNom
          : etape() === "adresse"
            ? texte().sansAdresse
            : texte().requis;
      signaler(message);
      (champ ?? formulaire.querySelector("input"))?.focus();
      return;
    }
    signaler("");
    if (etape() === "smtp") void enregistrer();
    else aller(etapes[etapes.indexOf(etape()) + 1]);
  }
  return (
    <Show
      when={!termine()}
      fallback={
        <>
          <p role="alert">{erreur()}</p>
          <a href="/">{texte().connexion}</a>
        </>
      }
    >
      <Show
        when={etape() !== "bienvenue"}
        fallback={
          <section class={styles.accueil}>
            <h1>{texte().bienvenue}</h1>
            <p>
              <Show when={props.etat.adresse} fallback={texte().depart}>
                {texte().invite} <strong>{props.etat.adresse}</strong>.
              </Show>
            </p>
            <button
              class={styles.action}
              type="button"
              onClick={() => aller(etapes[1])}
            >
              {texte().commencer}
            </button>
            <small>{props.etat.premiere ? texte().admin : texte().prive}</small>
          </section>
        }
      >
        <form
          class={styles.formulaire}
          ref={formulaire}
          novalidate
          onInput={() => signaler("")}
          onSubmit={(e) => {
            e.preventDefault();
            suivant();
          }}
        >
          <Etapes active={numero(etape(), props.etat)} />
          <fieldset
            disabled={occupe()}
            data-erreur={erreur() ? "true" : "false"}
          >
            <Show when={etape()} keyed>
              {(e) => (
                <Question etape={e} valeurs={valeurs} erreur={erreur()} />
              )}
            </Show>
          </fieldset>
          <Show when={erreur()}>
            <p id="erreur" role="alert">
              {erreur()}
            </p>
          </Show>
          <button
            type="submit"
            class={styles.action}
            disabled={occupe()}
            aria-busy={occupe() ? "true" : "false"}
          >
            <Show
              when={occupe()}
              fallback={etape() === "smtp" ? texte().tester : texte().suivant}
            >
              <span role="status" class={styles.sr}>
                {texte().verification}
              </span>
              <span class={styles.points} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </Show>
          </button>
          <button
            type="button"
            disabled={occupe()}
            class={styles.retour}
            onClick={() => aller(etapes[etapes.indexOf(etape()) - 1])}
          >
            ← {texte().retour}
          </button>
        </form>
      </Show>
    </Show>
  );
}

function numero(etape: Etape, etat: Etat) {
  switch (etape) {
    case "adresse":
      return 2;
    case "imap":
      return etat.adresse ? 2 : 3;
    case "smtp":
      return 3;
    default:
      return 1;
  }
}

function Question(props: {
  etape: Etape;
  valeurs: ReturnType<typeof parametres> & {
    nom: string;
    adresse: string;
    code: string;
  };
  erreur: string;
}) {
  const e = props.etape;
  const valeurs = props.valeurs;
  if (e === "bienvenue") return null;
  if (e === "imap" || e === "smtp") {
    return (
      <>
        <h1>{texte()[e]}</h1>
        <small>{valeurs.adresse}</small>
        <Serveur protocole={e} valeurs={valeurs} adresse={valeurs.adresse} />
      </>
    );
  }
  const type = { adresse: "email", code: "password", nom: "text" } as const;
  const completion = {
    adresse: "email",
    code: "one-time-code",
    nom: "name",
  } as const;
  return (
    <>
      <h1>
        <label for="reponse">{texte()[e]}</label>
      </h1>
      <input
        class={styles.reponse}
        id="reponse"
        name={e}
        required
        aria-invalid={props.erreur ? "true" : "false"}
        aria-describedby={props.erreur ? "erreur" : undefined}
        type={type[e]}
        autocomplete={completion[e]}
        maxlength={e === "nom" ? 100 : 254}
        defaultValue={valeurs[e]}
        onInput={(event) => (valeurs[e] = event.currentTarget.value.trim())}
      />
      <Show when={e !== "nom"}>
        <small>{e === "code" ? texte().preuve : texte().existante}</small>
      </Show>
    </>
  );
}

function sequence(etat: Etat) {
  const etapes: Etape[] = ["bienvenue"];
  if (etat.code_requis) etapes.push("code");
  etapes.push("nom");
  if (!etat.adresse) etapes.push("adresse");
  etapes.push("imap", "smtp");
  return etapes;
}
