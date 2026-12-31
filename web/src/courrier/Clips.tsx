import {
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  useContext,
} from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { request } from "../sync/api";
import { ConfirmerGeste } from "./Confirmation";
import styles from "./clips.module.css";
import cadre from "./courrier.module.css";
import { cheminLettre } from "./suivi";

interface Clip {
  id: number;
  fil: string;
  message: string;
  nom: string | null;
  adresse: string | null;
  objet: string;
  texte: string;
}

function Introduction() {
  return (
    <div class={styles.illustration}>
      <p>
        <strong>{t("clipQuestion")}</strong> {t("clipIntro")}{" "}
        <strong>{t("clipInstruction")}</strong> {t("clipConclusion")}
      </p>
    </div>
  );
}

function Carte(props: { clip: Clip; retirer: () => void }) {
  const preparer = useContext(ConfirmerGeste);
  const [enCours, attendre] = createSignal(false);
  const nom = () => props.clip.nom || props.clip.adresse || t("unknownSender");
  async function retirer() {
    attendre(true);
    const confirmer = preparer();
    try {
      await request(`/clips/${props.clip.id}`, "DELETE");
      props.retirer();
      confirmer({ avis: "clipRemoved" });
    } catch {
      attendre(false);
      confirmer({ avis: "clipRemoveError" });
    }
  }
  return (
    <li class={styles.carte}>
      <a
        href={cheminLettre(props.clip.fil, props.clip.message)}
        state={JSON.stringify({ retour: "/clips" })}
      >
        <span class={styles.avatar} aria-hidden="true">
          <Avatar nom={nom()} />
        </span>
        <strong>{nom()}</strong> {t("clipIn")}{" "}
        {props.clip.objet || t("noSubject")}
        <div>
          <mark>{props.clip.texte}</mark>
        </div>
      </a>
      <button
        type="button"
        disabled={enCours()}
        title={t("removeClip")}
        aria-label={t("removeClip")}
        onClick={() => void retirer()}
      >
        <Icone nom="corbeille" libelle={t("removeClip")} />
      </button>
    </li>
  );
}

export default function Clips() {
  const [liste, afficher] = createSignal<Clip[]>([]);
  const [etat, annoncer] = createSignal<"chargement" | "pret" | "erreur">(
    "chargement",
  );
  const arret = new AbortController();
  onCleanup(() => arret.abort());
  async function charger() {
    annoncer("chargement");
    try {
      const reponse = await request("/clips", "GET", undefined, arret.signal);
      afficher(await reponse.json());
      annoncer("pret");
    } catch {
      annoncer("erreur");
    }
  }
  onSettled(() => {
    void charger();
  });
  return (
    <main class={styles.page}>
      <h1 class={cadre.titreSuite}>{t("clips")}</h1>
      <Show when={etat() === "chargement"}>
        <p role="status">{t("clipsLoading")}</p>
      </Show>
      <Show when={etat() === "erreur"}>
        <p role="alert">
          {t("clipsError")}{" "}
          <button type="button" onClick={() => void charger()}>
            {t("retry")}
          </button>
        </p>
      </Show>
      <Show when={etat() === "pret"}>
        <Show when={liste().length} fallback={<Introduction />}>
          <ul class={styles.liste}>
            <For each={liste()}>
              {(clip) => (
                <Carte
                  clip={clip}
                  retirer={() =>
                    afficher((liste) => liste.filter((c) => c.id !== clip.id))
                  }
                />
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </main>
  );
}
