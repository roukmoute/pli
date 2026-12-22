import { createSignal, Show } from "solid-js";
import type { Endpoint, Protocol } from "../../sync/servers";
import styles from "./assistant.module.css";
import { texte } from "./textes";

export function parametres(banc: boolean) {
  function serveur(protocole: Protocol): Endpoint {
    if (banc)
      return {
        host: "127.0.0.1",
        port: protocole === "imap" ? 3993 : 3465,
        tls: "implicit",
      };
    return protocole === "imap"
      ? { host: "", port: 993, tls: "implicit" }
      : { host: "", port: 587, tls: "starttls" };
  }
  return {
    imap: serveur("imap"),
    smtp: serveur("smtp"),
    secret: "",
    distinct: false,
    login: "",
    motDePasse: "",
  };
}

export default function Serveur(props: {
  protocole: Protocol;
  valeurs: ReturnType<typeof parametres>;
  adresse: string;
}) {
  const valeurs = props.valeurs;
  const reception = props.protocole === "imap";
  const serveur = valeurs[props.protocole];
  const [partage, choisir] = createSignal(!valeurs.distinct);
  const domaine = props.adresse.split("@")[1];
  const sigle = props.protocole.toUpperCase();
  let port!: HTMLInputElement;
  function chiffrer(tls: string) {
    const [implicite, starttls] = reception ? [993, 143] : [465, 587];
    if ([implicite, starttls].includes(port.valueAsNumber)) {
      serveur.port = tls === "implicit" ? implicite : starttls;
      port.value = String(serveur.port);
    }
    serveur.tls = tls === "implicit" ? "implicit" : "starttls";
  }
  return (
    <div class={styles.serveur}>
      <label>
        {texte().serveur} {sigle}
        <input
          required
          name="host"
          autocomplete="off"
          spellcheck={false}
          autocapitalize="off"
          placeholder={`${props.protocole}.${domaine}`}
          value={serveur.host}
          onInput={(e) => (serveur.host = e.currentTarget.value.trim())}
        />
      </label>
      <div class={styles.transport}>
        <label>
          {texte().port}
          <input
            ref={port}
            required
            name="port"
            inputmode="numeric"
            type="number"
            min="1"
            max="65535"
            value={serveur.port}
            onInput={(e) => (serveur.port = e.currentTarget.valueAsNumber)}
          />
        </label>
        <label>
          {texte().securite}
          <select
            name="tls"
            value={serveur.tls}
            onChange={(e) => chiffrer(e.currentTarget.value)}
          >
            <option value="implicit">{texte().implicite}</option>
            <option value="starttls">STARTTLS</option>
          </select>
        </label>
      </div>
      <Show
        when={reception}
        fallback={
          <>
            <label class={styles.partage}>
              <input
                type="checkbox"
                checked={partage()}
                onChange={(e) => {
                  choisir(e.currentTarget.checked);
                  valeurs.distinct = !e.currentTarget.checked;
                }}
              />
              {texte().partager}
            </label>
            <Show when={!partage()}>
              <label>
                {texte().smtpLogin}
                <input
                  required
                  name="smtpLogin"
                  autocomplete="username"
                  value={valeurs.login}
                  onInput={(e) =>
                    (valeurs.login = e.currentTarget.value.trim())
                  }
                />
              </label>
              <label>
                {texte().smtpSecret}
                <input
                  required
                  name="smtpSecret"
                  type="password"
                  autocomplete="current-password"
                  value={valeurs.motDePasse}
                  onInput={(e) => (valeurs.motDePasse = e.currentTarget.value)}
                />
              </label>
            </Show>
            <small>{texte().aucunEnvoi}</small>
          </>
        }
      >
        <label>
          {texte().acces}
          <input
            required
            name="password"
            type="password"
            autocomplete="current-password"
            value={valeurs.secret}
            onInput={(e) => (valeurs.secret = e.currentTarget.value)}
          />
        </label>
        <small>{texte().aide}</small>
      </Show>
    </div>
  );
}
