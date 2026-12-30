import { createEffect, createSignal, Match, Show, Switch } from "solid-js";
import { entete } from "../../courrier/bienvenue/sujets";
import { DateCourrier } from "../../courrier/DateCourrier";
import { InvitationTri } from "../../courrier/InvitationTri";
import { Sceau } from "../../courrier/LettreRecyclage";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import { agirAccueil, type Conseil } from "../../sync/bienvenue";
import { Logo } from "./Logo";
import { texte } from "./visite";
import styles from "./visite.module.css";

type Etape = "pret" | "intro" | "attente" | "tri" | "lettre";

function Resume(props: { adresse: string; commencer: () => void }) {
  return (
    <section class={styles.resume}>
      <h1>{texte().pret}</h1>
      <ul>
        <li>
          <Coche />
          <span>
            <strong>
              <bdi>{props.adresse}</bdi>
            </strong>{" "}
            {texte().compte}
          </span>
        </li>
        <li>
          <Coche />
          {texte().synchro}
        </li>
        <li>
          <Coche />
          {texte().actif}
        </li>
      </ul>
      <h2>{texte().apres}</h2>
      <p>{texte().invitation}</p>
      <button type="button" class={styles.action} onClick={props.commencer}>
        {texte().commencer}
      </button>
    </section>
  );
}

function Coche() {
  return (
    <span aria-hidden="true" class={styles.coche}>
      <Icone nom="coche" libelle={texte().pret} />
    </span>
  );
}

function Expediteur(props: {
  choisir: (oui: boolean) => void;
  occupe: boolean;
}) {
  return (
    <>
      <p class={styles.intro}>
        {t("screenIntro")}
        <br />
        {t("screenChoice")}
      </p>
      <h2 class={styles.section}>{t("screenQuestion")}</h2>
      <div class={styles.expediteur}>
        <div class={styles.choix}>
          <button
            type="button"
            class={styles.halo}
            disabled={props.occupe}
            onClick={() => props.choisir(true)}
          >
            <span aria-hidden="true">
              <Icone nom="oui" libelle={t("screenYes")} />
            </span>
            {t("screenYes")}
          </button>
          <button
            type="button"
            disabled={props.occupe}
            onClick={() => props.choisir(false)}
          >
            <span aria-hidden="true">
              <Icone nom="non" libelle={t("screenNo")} />
            </span>
            {t("screenNo")}
          </button>
        </div>
        <Sceau />
        <div>
          <strong>{t("recyclingTeam")}</strong>
          <br />
          {entete("bienvenue").titre}{" "}
          <span>— {entete("bienvenue").extrait}</span>
        </div>
      </div>
    </>
  );
}

function CourrierRecu(props: { lettre: Conseil; ouvrir: () => void }) {
  return (
    <>
      <h2 class={styles.section}>{t("newThreads")}</h2>
      <button type="button" class={styles.lettre} onClick={props.ouvrir}>
        <Sceau />
        <span>
          <strong>{entete("bienvenue").titre}</strong>
          <small>
            {t("recyclingTeam")} — {entete("bienvenue").extrait}
          </small>
        </span>
        <DateCourrier instant={props.lettre.recu} />
      </button>
    </>
  );
}

function Note(props: { etape: Etape; suivant: () => void }) {
  return (
    <aside class={styles.note} aria-live="polite">
      <Switch>
        <Match when={props.etape === "intro"}>
          <h2>{texte().bienvenue}</h2>
          <p>
            {texte().introduction} <strong>{texte().choix}</strong>{" "}
            {texte().ancien}
          </p>
          <button type="button" class={styles.action} onClick={props.suivant}>
            {texte().suite}
          </button>
        </Match>
        <Match when={props.etape === "attente"}>
          <h2>{texte().attente}</h2>
          <p>
            {texte().premiere} <strong>{texte().ouvrir}</strong>
          </p>
        </Match>
        <Match when={props.etape === "tri"}>
          <h2>{texte().essayer}</h2>
          <p>
            <strong>{texte().accord}</strong> {texte().refus}
          </p>
          <p>
            <em>{texte().portee}</em>
          </p>
        </Match>
        <Match when={props.etape === "lettre"}>
          <h2>{texte().merci}</h2>
          <p>
            {texte().arrivee} <strong>{texte().lire}</strong>
          </p>
          <p>
            <em>{texte().conseils}</em>
          </p>
        </Match>
      </Switch>
    </aside>
  );
}

export default function Visite(props: {
  adresse: string;
  terminer: (lettres: Conseil[]) => void;
}) {
  const [etape, aller] = createSignal<Etape>("pret");
  const [lettres, recevoir] = createSignal<Conseil[]>([]);
  const [occupe, attendre] = createSignal(false);
  const [erreur, signaler] = createSignal(false);
  let page!: HTMLElement;
  createEffect(etape, () => {
    page.focus({ preventScroll: true });
    page.scrollIntoView?.({ block: "start" });
  });

  async function choisir(oui: boolean) {
    if (occupe()) return;
    attendre(true);
    signaler(false);
    try {
      const suite = await agirAccueil({ action: oui ? "accepter" : "passer" });
      // Une autre session peut déjà avoir lu ou retiré le message.
      if (!oui || !suite.some((l) => l.sujet === "bienvenue" && l.nouvelle))
        return props.terminer(suite);
      recevoir(suite);
      aller("lettre");
    } catch {
      signaler(true);
    } finally {
      attendre(false);
    }
  }

  function ouvrir() {
    history.pushState({ retour: "/reception" }, "", "/conseils/bienvenue");
    props.terminer(lettres());
  }

  return (
    <main ref={page} class={styles.visite} tabindex={-1} data-etape={etape()}>
      <Logo />
      <Show
        when={etape() !== "pret"}
        fallback={
          <Resume adresse={props.adresse} commencer={() => aller("intro")} />
        }
      >
        <section class={styles.boite}>
          <h1>{t(etape() === "tri" ? "screener" : "inbox")}</h1>
          <Show when={etape() === "attente"}>
            <button
              type="button"
              class={`${styles.tri} ${styles.halo}`}
              onClick={() => aller("tri")}
            >
              <InvitationTri nombre={1} />
            </button>
          </Show>
          <Show when={etape() === "tri"}>
            <Expediteur choisir={choisir} occupe={occupe()} />
          </Show>
          <Show when={lettres().find((l) => l.sujet === "bienvenue")}>
            {(l) => <CourrierRecu ouvrir={ouvrir} lettre={l()} />}
          </Show>
          <Note etape={etape()} suivant={() => aller("attente")} />
        </section>
      </Show>
      <Show when={erreur()}>
        <p role="alert">{texte().erreur}</p>
      </Show>
      <button
        class={styles.passer}
        type="button"
        disabled={occupe()}
        onClick={() =>
          lettres().length ? props.terminer(lettres()) : void choisir(false)
        }
      >
        {lettres().length ? texte().terminer : texte().passer}
      </button>
    </main>
  );
}
