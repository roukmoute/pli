/**
 * Envoi signé ou chiffré de la rédaction complète. La lettre se scelle dans le navigateur,
 * avec les clés du trousseau : le serveur ne reçoit que l’entité PGP/MIME, jamais une clé
 * privée ni sa phrase secrète. Une lettre voulue scellée ne part jamais en clair sans une
 * décision explicite.
 */
import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n";
import { moteur } from "../pgp";
import type { Trousseau } from "../pgp/trousseau";
import { request } from "../sync/api";
import type { OptionsEnvoi } from "../sync/envoi";
import type { Redaction } from "../sync/redaction";
import { Dialogue } from "./Archives";
import { ALaPlace } from "./BarreRedaction";
import { CommandeEnvoi } from "./Envoi";
import styles from "./redaction.module.css";

type Moteur = Awaited<ReturnType<typeof moteur>>;

/** Octets d’une pièce déposée, relus pour la sceller avec la lettre. */
export async function lirePiece(brouillon: string, piece: string) {
  const reponse = await request(
    `/drafts/${encodeURIComponent(brouillon)}/attachments/${encodeURIComponent(piece)}`,
  );
  return new Uint8Array(await reponse.arrayBuffer());
}

/** Décision attendue dans une boîte de dialogue, puis rendue à l’envoi. */
interface Attente<T> {
  rendre: (valeur: T) => void;
}

/** Clés publiques des destinataires, et les adresses qui n’en ont pas. */
async function clesDe(trousseau: Trousseau, adresses: string[]) {
  const cles = await Promise.all(adresses.map((a) => trousseau.publique(a)));
  return {
    armures: cles.flatMap((cle) => (cle ? [cle.armure] : [])),
    sans: adresses.filter((_, i) => !cles[i]),
  };
}

/** Ce qu’il faut pour sceller une lettre : ses options, ses clés et les décisions. */
interface Scellement {
  redaction: Redaction;
  trousseau: Trousseau;
  /** Adresse de l’identité qui signe. */
  adresse: string;
  signer: boolean;
  chiffrer: boolean;
  charger: () => Promise<Moteur>;
  lire: (brouillon: string, piece: string) => Promise<Uint8Array>;
  /** Vrai si la personne décide d’envoyer sans chiffrer pour ces adresses. */
  enClair: (adresses: string[]) => Promise<boolean>;
  /** Phrase secrète saisie, ou rien si la personne renonce. */
  phrase: (fausse: boolean) => Promise<string | undefined>;
}

/** Ce qui empêche de sceller cette lettre, dit avant de demander un secret. */
function obstacle(redaction: Redaction) {
  if (redaction.liens().pieces.length) return t("pgpReusedParts");
  if (redaction.pieces.liste().some((p) => p.etat !== "complete"))
    return t("sendAttachments");
}

/** Clés pour lesquelles chiffrer : vide en clair, rien si la personne renonce. */
async function chiffrementPour(s: Scellement) {
  if (!s.chiffrer) return [];
  const { to, cc, bcc } = s.redaction.contenu().destinataires;
  const adresses = [...to, ...cc, ...bcc].map((c) => c.address.toLowerCase());
  const cles = await clesDe(s.trousseau, adresses);
  if (!cles.sans.length) return cles.armures;
  return (await s.enClair(cles.sans)) ? [] : undefined;
}

/** Clé privée ouverte par sa phrase, demandée de nouveau tant qu’elle est fausse. */
async function signataireDe(s: Scellement, m: Moteur, armure: string) {
  for (let fausse = false; ; fausse = true) {
    const secret = await s.phrase(fausse);
    if (secret === undefined) return undefined;
    const ouverte = await m.importerPrivee(armure, secret).then(
      () => true,
      () => false,
    );
    if (ouverte) return { armure, phrase: secret };
  }
}

/**
 * Les options de l’envoi, avec l’entité scellée si la lettre l’est ; un message si un
 * obstacle l’empêche ; rien si la personne renonce.
 */
export async function preparer(
  s: Scellement,
  options: OptionsEnvoi,
): Promise<OptionsEnvoi | string | undefined> {
  const empeche = obstacle(s.redaction);
  if (empeche) return empeche;
  // La version enregistrée est celle qui se scelle, puis qui part.
  await s.redaction.enregistrer();
  if (s.redaction.aSauver() || !s.redaction.existe()) return t("sendSaveError");
  const pour = await chiffrementPour(s);
  if (pour === undefined) return undefined;
  // Décidé en clair et sans signature, l’envoi redevient ordinaire.
  if (!s.signer && !pour.length) return options;
  const privee = await s.trousseau.privee(s.adresse);
  if (s.signer && !privee) return t("pgpNoPrivateKey");
  const m = await s.charger();
  // La copie gardée dans Envoyés se chiffre aussi pour l’expéditeur.
  if (pour.length && privee) pour.push(await m.publiqueDe(privee.armure));
  const signataire =
    s.signer && privee ? await signataireDe(s, m, privee.armure) : undefined;
  if (s.signer && !signataire) return undefined;
  const contenu = s.redaction.contenu();
  const pieces = await Promise.all(
    s.redaction.pieces.liste().map(async (p) => ({
      nom: p.nom,
      type: p.type,
      octets: await s.lire(s.redaction.id, p.id),
    })),
  );
  const entite = await m.sceller(
    {
      texte: contenu.texte,
      html: contenu.format === "texte" ? "" : contenu.html,
      pieces,
    },
    { signer: signataire, pour },
  );
  return { ...options, corpsPgp: entite };
}

export function CommandeScellee(props: {
  redaction: Redaction;
  /** Adresse de la boîte, tant que l’identité du brouillon n’est pas connue. */
  identite: string;
  trousseau?: Trousseau;
  /** Chargement d’OpenPGP.js et lecture des pièces, remplaçables dans les tests. */
  charger?: () => Promise<Moteur>;
  lire?: (brouillon: string, piece: string) => Promise<Uint8Array>;
  /** Ctrl ou Cmd + Entrée envoie la lettre, scellée comme par le bouton. */
  raccourci?: boolean;
}) {
  const redaction = props.redaction;
  const [signer, choisirSigner] = createSignal(false);
  const [chiffrer, choisirChiffrer] = createSignal(false);
  const [manquantes, attendreManquantes] = createSignal<
    Attente<boolean> & { adresses: string[] }
  >();
  const [phrase, attendrePhrase] = createSignal<
    Attente<string | undefined> & { fausse: boolean }
  >();
  const [erreur, expliquer] = createSignal("");
  const [occupe, occuper] = createSignal(false);

  async function sceller(options: OptionsEnvoi, trousseau: Trousseau) {
    const issue = await preparer(
      {
        redaction,
        trousseau,
        adresse: (
          redaction.contenu().identite ??
          redaction.expediteur()?.adresse ??
          props.identite
        ).toLowerCase(),
        signer: signer(),
        chiffrer: chiffrer(),
        charger: props.charger ?? moteur,
        lire: props.lire ?? lirePiece,
        enClair: (adresses) =>
          new Promise((rendre) => attendreManquantes({ adresses, rendre })),
        phrase: (fausse) =>
          new Promise((rendre) => attendrePhrase({ rendre, fausse })),
      },
      options,
    );
    if (typeof issue === "string") expliquer(issue);
    else if (issue) await redaction.envoi.envoyer(issue);
  }

  async function envoyer(options: OptionsEnvoi) {
    expliquer("");
    const objetVide = !redaction.contenu().objet.trim() && !options.sansObjet;
    // Sans option, ou pour un objet à confirmer, la commande ordinaire suffit : elle ne
    // poste rien avant la confirmation.
    if ((!signer() && !chiffrer()) || objetVide)
      return redaction.envoi.envoyer(options);
    if (!props.trousseau) return expliquer(t("pgpUnavailable"));
    occuper(true);
    try {
      await sceller(options, props.trousseau);
    } catch {
      expliquer(t("pgpSealFailed"));
    } finally {
      occuper(false);
    }
  }

  return (
    <>
      <ALaPlace place="options">
        <fieldset class={styles.scellement}>
          <label>
            <input
              type="checkbox"
              checked={signer()}
              onChange={(e) => choisirSigner(e.currentTarget.checked)}
            />
            {t("pgpSign")}
          </label>
          <label>
            <input
              type="checkbox"
              checked={chiffrer()}
              onChange={(e) => choisirChiffrer(e.currentTarget.checked)}
            />
            {t("pgpEncrypt")}
          </label>
        </fieldset>
      </ALaPlace>
      <CommandeEnvoi
        envoi={redaction.envoi}
        programmable
        envoyer={envoyer}
        raccourci={props.raccourci}
      />
      <Show when={occupe()}>
        <p role="status">{t("pgpSealing")}</p>
      </Show>
      <Show when={erreur()}>
        {(message) => <p role="alert">{message()}</p>}
      </Show>
      <Show when={manquantes()}>
        {(attente) => (
          <Dialogue
            titre={t("pgpMissingKeysTitle")}
            renoncer={() => {
              attendreManquantes(undefined);
              attente().rendre(false);
            }}
            fermeture={t("continueWriting")}
          >
            <p>{t("pgpMissingKeysIntro")}</p>
            <ul>
              <For each={attente().adresses}>{(a) => <li>{a}</li>}</For>
            </ul>
            <button
              type="button"
              onClick={() => {
                attendreManquantes(undefined);
                attente().rendre(true);
              }}
            >
              {t("pgpSendClear")}
            </button>
          </Dialogue>
        )}
      </Show>
      <Show when={phrase()}>
        {(attente) => (
          <Dialogue
            titre={t("pgpPassphraseTitle")}
            renoncer={() => {
              attendrePhrase(undefined);
              attente().rendre(undefined);
            }}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const secret = String(
                  new FormData(e.currentTarget).get("phrase") ?? "",
                );
                attendrePhrase(undefined);
                attente().rendre(secret);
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
    </>
  );
}
