/**
 * Clés OpenPGP de la boîte, gardées dans ce navigateur : la clé privée de chaque identité,
 * vérifiée avec sa phrase secrète, et les clés publiques des correspondants. Rien ne part
 * vers le serveur ; OpenPGP.js ne se charge qu’à l’import d’une clé.
 */
import { createSignal, For, onSettled, Show } from "solid-js";
import { Bouton } from "../components/Bouton";
import { t } from "../i18n";
import { empreinteLisible, moteur } from "../pgp";
import type { CleGardee, Trousseau } from "../pgp/trousseau";
import styles from "./reglages.module.css";

type Moteur = Awaited<ReturnType<typeof moteur>>;

/** Champ du formulaire, lu à l’envoi. */
const champ = (formulaire: HTMLFormElement, nom: string) =>
  String(new FormData(formulaire).get(nom) ?? "");

/** Importe la clé privée de l’identité : rien si elle est gardée, sinon un message. */
export async function importerPrivee(
  trousseau: Trousseau,
  charger: () => Promise<Moteur>,
  adresse: string,
  saisie: { armure: string; phrase: string },
) {
  const lue = await (await charger())
    .importerPrivee(saisie.armure, saisie.phrase)
    .catch(() => undefined);
  if (!lue) return t("pgpKeyInvalid");
  if (!lue.adresses.includes(adresse.toLowerCase()))
    return t("pgpKeyOtherAddress");
  await trousseau.garderPrivee(adresse, lue);
}

function ClePrivee(props: {
  adresse: string;
  trousseau: Trousseau;
  charger: () => Promise<Moteur>;
}) {
  const [gardee, garder] = createSignal<CleGardee>();
  const [erreur, expliquer] = createSignal("");
  const relire = async () =>
    garder(await props.trousseau.privee(props.adresse));
  onSettled(() => void relire());
  async function importer(formulaire: HTMLFormElement) {
    expliquer("");
    const refus = await importerPrivee(
      props.trousseau,
      props.charger,
      props.adresse,
      {
        armure: champ(formulaire, "armure"),
        phrase: champ(formulaire, "phrase"),
      },
    );
    // La clé et sa phrase ne restent pas dans la page.
    formulaire.reset();
    if (refus) return expliquer(refus);
    await relire();
  }
  return (
    <fieldset class={styles.section}>
      <legend>
        {t("pgpPrivateKey")} · {props.adresse}
      </legend>
      <Show
        when={gardee()}
        fallback={
          <form
            class={styles.champ}
            onSubmit={(e) => {
              e.preventDefault();
              void importer(e.currentTarget);
            }}
          >
            <label class={styles.champ}>
              {t("pgpPrivateKeyArmor")}
              <textarea name="armure" required rows={4} spellcheck={false} />
            </label>
            <label class={styles.champ}>
              {t("pgpPassphraseTitle")}
              <input
                name="phrase"
                type="password"
                autocomplete="off"
                required
              />
            </label>
            <Show when={erreur()}>
              {(message) => <p role="alert">{message()}</p>}
            </Show>
            <Bouton type="submit">{t("pgpImportPrivate")}</Bouton>
          </form>
        }
      >
        {(cle) => (
          <p>
            {t("pgpFingerprint")}{" "}
            <code>{empreinteLisible(cle().empreinte)}</code>{" "}
            <button
              type="button"
              onClick={async () => {
                await props.trousseau.retirerPrivee(props.adresse);
                await relire();
              }}
            >
              {t("pgpRemovePrivate")}
            </button>
          </p>
        )}
      </Show>
    </fieldset>
  );
}

function ClesPubliques(props: {
  trousseau: Trousseau;
  charger: () => Promise<Moteur>;
}) {
  const [cles, garder] = createSignal<CleGardee[]>([]);
  const [erreur, expliquer] = createSignal("");
  const relire = async () => garder(await props.trousseau.publiques());
  onSettled(() => void relire());
  async function ajouter(formulaire: HTMLFormElement) {
    expliquer("");
    const lue = await (await props.charger())
      .importerPublique(champ(formulaire, "armure"))
      .catch(() => undefined);
    if (!lue) return expliquer(t("pgpPublicInvalid"));
    await props.trousseau.garderPublique(lue);
    formulaire.reset();
    await relire();
  }
  return (
    <fieldset class={styles.section}>
      <legend>{t("pgpPublicKeys")}</legend>
      <Show
        when={cles().length}
        fallback={<p class={styles.aide}>{t("pgpNoPublicKey")}</p>}
      >
        <ul aria-label={t("pgpPublicKeys")}>
          <For each={cles()}>
            {(cle) => (
              <li>
                {cle.adresse} <code>{empreinteLisible(cle.empreinte)}</code>{" "}
                <button
                  type="button"
                  onClick={async () => {
                    await props.trousseau.retirerPublique(cle.adresse);
                    await relire();
                  }}
                >
                  {t("pgpRemovePublic")} {cle.adresse}
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <form
        class={styles.champ}
        onSubmit={(e) => {
          e.preventDefault();
          void ajouter(e.currentTarget);
        }}
      >
        <label class={styles.champ}>
          {t("pgpPublicKeyArmor")}
          <textarea name="armure" required rows={4} spellcheck={false} />
        </label>
        <Show when={erreur()}>
          {(message) => <p role="alert">{message()}</p>}
        </Show>
        <Bouton type="submit">{t("pgpAddPublic")}</Bouton>
      </form>
    </fieldset>
  );
}

export function ClesPgp(props: {
  identites: readonly { adresse: string }[];
  trousseau: Trousseau;
  /** Chargement d’OpenPGP.js, remplaçable dans les tests. */
  charger?: () => Promise<Moteur>;
}) {
  const charger = () => (props.charger ?? moteur)();
  return (
    <section class={styles.section} aria-labelledby="cles-pgp">
      <h2 id="cles-pgp">{t("pgpKeys")}</h2>
      <p class={styles.aide}>{t("pgpKeysHelp")}</p>
      <For each={props.identites}>
        {(identite) => (
          <ClePrivee
            adresse={identite.adresse}
            trousseau={props.trousseau}
            charger={charger}
          />
        )}
      </For>
      <ClesPubliques trousseau={props.trousseau} charger={charger} />
    </section>
  );
}
