/**
 * Lettre scellée en PGP/MIME. Une lettre signée se vérifie dès son ouverture ; une lettre
 * chiffrée se déchiffre sur demande, avec la phrase secrète de la clé gardée dans ce
 * navigateur. OpenPGP.js ne se charge que pour cela.
 */
import {
  createSignal,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { t } from "../i18n";
import { type EtatSignature, empreinteLisible, moteur } from "../pgp";
import { binaire, type Contenu as ContenuDechiffre } from "../pgp/mime";
import type { Trousseau } from "../pgp/trousseau";
import { request } from "../sync/api";
import type { Contenu, Entete } from "../sync/lecture";
import { Dialogue } from "./Archives";
import styles from "./lecture.module.css";

const LettreDechiffree = lazy(() => import("./LettreDechiffree"));

type Moteur = Awaited<ReturnType<typeof moteur>>;

/** Ce dont la lettre a besoin : son trousseau, OpenPGP.js et sa source brute. */
interface Acces {
  message: Entete;
  trousseau?: Trousseau;
  charger: () => Promise<Moteur>;
  lire: (id: string) => Promise<string>;
}

/** Source brute d’une lettre, en Latin-1 : chaque octet garde sa valeur pour la signature. */
export async function lireSource(id: string) {
  const reponse = await request(`/messages/${encodeURIComponent(id)}/eml`);
  return binaire(new Uint8Array(await reponse.arrayBuffer()));
}

/** Ce que dit la signature, en toutes lettres : jamais par la seule couleur. */
export function EtatSignaturePgp(props: { etat?: EtatSignature }) {
  const valide = () => {
    const etat = props.etat;
    return etat?.etat === "valide" ? etat : undefined;
  };
  return (
    <Switch>
      <Match when={valide()}>
        {(v) => (
          <p role="status" class={styles.signature} data-etat="valide">
            <span aria-hidden="true">✓ </span>
            {t("pgpSignatureValid")} {v().adresse} ({t("pgpFingerprint")}{" "}
            {empreinteLisible(v().empreinte)})
          </p>
        )}
      </Match>
      <Match when={props.etat?.etat === "invalide"}>
        <p role="alert" class={styles.signature} data-etat="invalide">
          <span aria-hidden="true">✗ </span>
          {t("pgpSignatureInvalid")}
        </p>
      </Match>
      <Match when={props.etat?.etat === "cle_absente"}>
        <p role="status" class={styles.signature} data-etat="cle_absente">
          <span aria-hidden="true">? </span>
          {t("pgpSignatureNoKey")}
        </p>
      </Match>
    </Switch>
  );
}

/** Signature d’une lettre signée. Sans la clé de l’expéditeur, rien à charger. */
export async function verifierSignature(a: Acces) {
  const adresse = a.message.adresse?.toLowerCase();
  const cle =
    adresse && a.trousseau ? await a.trousseau.publique(adresse) : undefined;
  if (!cle) return { etat: "cle_absente" } as const;
  const m = await a.charger();
  return m.verifier(await a.lire(a.message.id), [cle.armure]);
}

/** Clé privée qui ouvre la lettre : celle d’un destinataire de la boîte, sinon la première. */
async function cleDe(trousseau: Trousseau, message: Entete) {
  const privees = await trousseau.privees();
  const { to = [], cc = [] } = message.destinataires;
  const adresses = [...to, ...cc].map((c) => c.address.toLowerCase());
  return privees.find((c) => adresses.includes(c.adresse)) ?? privees[0];
}

type Ouverture =
  | { lue: { contenu: ContenuDechiffre; signature?: EtatSignature } }
  | { fausse: true }
  | { message: string };

/** Lettre chiffrée ouverte avec la phrase secrète de la clé qui la déchiffre. */
export async function ouvrirLettre(
  a: Acces,
  phrase: string,
): Promise<Ouverture> {
  const privee = a.trousseau && (await cleDe(a.trousseau, a.message));
  if (!a.trousseau || !privee) return { message: t("pgpNoKeyToDecrypt") };
  const m = await a.charger();
  const ouverte = await m.importerPrivee(privee.armure, phrase).then(
    () => true,
    () => false,
  );
  if (!ouverte) return { fausse: true };
  const adresse = a.message.adresse?.toLowerCase();
  const expediteur = adresse ? await a.trousseau.publique(adresse) : undefined;
  const lue = await m.dechiffrer(
    await a.lire(a.message.id),
    { armure: privee.armure, phrase },
    expediteur ? [expediteur.armure] : [],
  );
  return { lue };
}

/** Signature d’une lettre signée, que le lecteur montre au-dessus de son rendu. */
function LettreSignee(props: { acces: Acces }) {
  const [etat, constater] = createSignal<EtatSignature>();
  const [verifiee, terminer] = createSignal(false);
  // Une source illisible ou injoignable n’est pas une signature invalide.
  const [panne, signaler] = createSignal(false);
  onSettled(() => {
    void verifierSignature(props.acces)
      .then(constater, () => signaler(true))
      .finally(() => terminer(true));
  });
  return (
    <Show when={verifiee()} fallback={<p role="status">{t("pgpVerifying")}</p>}>
      <Show
        when={!panne()}
        fallback={<p role="status">{t("pgpVerifyUnavailable")}</p>}
      >
        <EtatSignaturePgp etat={etat()} />
      </Show>
    </Show>
  );
}

function LettreChiffree(props: { acces: Acces }) {
  const [lue, garder] = createSignal<{
    contenu: ContenuDechiffre;
    signature?: EtatSignature;
  }>();
  const [phrase, demander] = createSignal<{ fausse: boolean }>();
  const [erreur, expliquer] = createSignal("");
  const [occupe, occuper] = createSignal(false);
  async function ouvrir(secret: string) {
    occuper(true);
    try {
      const ouverture = await ouvrirLettre(props.acces, secret);
      if ("lue" in ouverture) garder(ouverture.lue);
      else if ("fausse" in ouverture) demander({ fausse: true });
      else expliquer(ouverture.message);
    } catch {
      expliquer(t("pgpDecryptFailed"));
    } finally {
      occuper(false);
    }
  }
  return (
    <Show
      when={lue()}
      fallback={
        <div class={styles.scellee}>
          <p>{t("pgpEncryptedLetter")}</p>
          <button
            type="button"
            disabled={occupe()}
            onClick={() => {
              expliquer("");
              demander({ fausse: false });
            }}
          >
            {t("pgpDecrypt")}
          </button>
          <Show when={occupe()}>
            <p role="status">{t("pgpDecrypting")}</p>
          </Show>
          <Show when={erreur()}>
            {(message) => <p role="alert">{message()}</p>}
          </Show>
          <Show when={phrase()}>
            {(attente) => (
              <Dialogue
                titre={t("pgpPassphraseTitle")}
                renoncer={() => demander(undefined)}
              >
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const secret = String(
                      new FormData(e.currentTarget).get("phrase") ?? "",
                    );
                    demander(undefined);
                    void ouvrir(secret);
                  }}
                >
                  <label>
                    {t("pgpPassphraseLabel")}
                    <input
                      name="phrase"
                      type="password"
                      autocomplete="off"
                      required
                    />
                  </label>
                  <Show when={attente().fausse}>
                    <p role="alert">{t("pgpPassphraseWrong")}</p>
                  </Show>
                  <button type="submit">{t("pgpPassphraseConfirm")}</button>
                </form>
              </Dialogue>
            )}
          </Show>
        </div>
      }
    >
      {(l) => (
        <>
          <EtatSignaturePgp etat={l().signature} />
          <Loading fallback={<p role="status">{t("pgpDecrypting")}</p>}>
            <LettreDechiffree contenu={l().contenu} />
          </Loading>
        </>
      )}
    </Show>
  );
}

export function LettrePgp(props: {
  message: Entete;
  contenu: Contenu;
  trousseau?: Trousseau;
  /** OpenPGP.js et la source brute, remplaçables dans les tests. */
  charger?: () => Promise<Moteur>;
  lire?: (id: string) => Promise<string>;
}) {
  const acces: Acces = {
    get message() {
      return props.message;
    },
    get trousseau() {
      return props.trousseau;
    },
    charger: () => (props.charger ?? moteur)(),
    lire: (id) => (props.lire ?? lireSource)(id),
  };
  return (
    <Show
      when={props.contenu.pgp === "chiffre"}
      fallback={<LettreSignee acces={acces} />}
    >
      <LettreChiffree acces={acces} />
    </Show>
  );
}
