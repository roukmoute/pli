import { useParams } from "@solidjs/router";
import { Show } from "solid-js";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import { agirAccueil, type Conseil, type Sujet } from "../../sync/bienvenue";
import { PILES } from "../../sync/piles";
import layout from "../courrier.module.css";
import { InvitationTri } from "../InvitationTri";
import { PresentationInterne } from "../LettreRecyclage";
import styles from "./conseil.module.css";
import { texte } from "./contenu";
import { entete } from "./sujets";

const liens = {
  boites: "/compte",
  navigation: "/fichiers",
  tri: "/formation",
  suivi: PILES[0].chemin,
  correspondants: "/historique-du-tri",
};

function PremiersPas(props: { adresse: string }) {
  return (
    <>
      <p>{texte().bonjour}</p>
      <p>
        {texte().debut}{" "}
        <strong class={styles.adresse}>
          <bdi>{props.adresse}</bdi>
        </strong>{" "}
        {texte().adresse}
      </p>
      <hr class={styles.trait} />
      <section class={styles.partie}>
        <h2>{t("screener")}</h2>
        <p>{texte().nouveaux}</p>
        <a class={styles.tri} href="/nouveaux-expediteurs">
          <InvitationTri />
        </a>
      </section>
      <section class={styles.partie}>
        <h2>
          {t("newThreads")} + {t("seenThreads")}
        </h2>
        <p>{texte().sections}</p>
      </section>
      <section class={styles.partie}>
        <h2>{texte().actions}</h2>
        <p>{texte().selection}</p>
        <div class={styles.barre} aria-hidden="true">
          <span>
            <Icone nom="plusTard" libelle={t("replyLaterShort")} />
            {t("replyLaterShort")}
          </span>
          <span>
            <Icone nom="deCote" libelle={t("setAside")} />
            {t("setAside")}
          </span>
          <span>
            <Icone nom="lu" libelle={t("markRead")} />
            {t("markRead")}
          </span>
          <span>
            <Icone nom="archive" libelle={t("archive")} />
            {t("archive")}
          </span>
        </div>
      </section>
      <section class={styles.partie}>
        <h2>
          {t("replyLater")} + {t("setAside")}
        </h2>
        <p>{texte().suivi}</p>
      </section>
      <section class={styles.partie}>
        <h2>
          {t("feed")} + {t("paperTrail")}
        </h2>
        <p>{texte().tri}</p>
      </section>
      <hr class={styles.trait} />
      <p>{texte().suite}</p>
      <p>— {t("recyclingTeam")}</p>
      <p class={styles.astuce}>
        <strong>{texte().astuce}</strong> · {texte().fin}
      </p>
    </>
  );
}

function Astuce(props: { sujet: Exclude<Sujet, "bienvenue"> }) {
  const contenu = () => texte().conseils[props.sujet];
  return (
    <>
      <p>{contenu()[0]}</p>
      <p>{contenu()[1]}</p>
      <a class={styles.lien} href={liens[props.sujet]}>
        {contenu()[2]}
      </a>
      <p>— {t("recyclingTeam")}</p>
    </>
  );
}

export default function LettreConseil(props: {
  adresse: string;
  lettres: Conseil[];
  actualiser: (lettres: Conseil[]) => void;
}) {
  const parametres = useParams<{ sujet: string }>();
  const lettre = () => props.lettres.find((l) => l.sujet === parametres.sujet);
  const retour = () => (
    <a href="/reception">
      <span aria-hidden="true">
        <Icone nom="reception" libelle={t("inbox")} />
      </span>
      {t("inbox")}
    </a>
  );
  return (
    <Show
      when={lettre()?.sujet}
      keyed
      fallback={
        <main class={layout.defilement}>
          <p class={layout.vide}>{retour()}</p>
        </main>
      }
    >
      {(sujet) => {
        async function faire(action: "lire" | "non_lue" | "retirer") {
          props.actualiser(await agirAccueil({ action, sujet }));
        }
        return (
          <PresentationInterne
            adresse={props.adresse}
            lettre={lettre()}
            titre={entete(sujet).titre}
            ouvrir={() => faire("lire")}
            classer={async (action) => {
              if (action !== "remettre") await faire(action);
            }}
            lien={retour()}
          >
            {sujet === "bienvenue" ? (
              <PremiersPas adresse={props.adresse} />
            ) : (
              <Astuce sujet={sujet} />
            )}
          </PresentationInterne>
        );
      }}
    </Show>
  );
}
