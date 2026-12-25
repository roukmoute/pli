import { createSignal, For, onSettled, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { PILES } from "../sync/piles";
import type { ApercuReponses } from "../sync/vues";
import { nomDe, objetDe } from "./Ligne";
import styles from "./pile-bas.module.css";

type Carte = ApercuReponses["fils"][number];

function Resume(props: { fil: Carte }) {
  return (
    <>
      <Avatar nom={nomDe(props.fil)} />
      <span class={styles.texte}>
        <span>{objetDe(props.fil)}</span>
        <span>{nomDe(props.fil)}</span>
      </span>
    </>
  );
}

interface Options {
  apercu?: ApercuReponses;
  retour?: string;
  ouvrir?: (compte: number, cible: string) => void;
}

export function PileBas(props: Options) {
  return (
    <Show when={props.apercu}>
      {(pile) => <Eventail {...props} pile={pile()} />}
    </Show>
  );
}

function Eventail(props: Options & { pile: ApercuReponses }) {
  const [ouverte, ouvrir] = createSignal(false);
  let zone!: HTMLDivElement;
  let bouton!: HTMLButtonElement;
  const fermerAilleurs = (e: Event) => {
    if (!zone.contains(e.target as Node)) ouvrir(false);
  };
  function echapper(e: KeyboardEvent) {
    if (e.key !== "Escape" || !ouverte()) return;
    ouvrir(false);
    if (zone.contains(document.activeElement)) bouton.focus();
  }
  onSettled(() => {
    document.addEventListener("keydown", echapper);
    document.addEventListener("pointerdown", fermerAilleurs);
    document.addEventListener("focusin", fermerAilleurs);
    return () => {
      document.removeEventListener("keydown", echapper);
      document.removeEventListener("pointerdown", fermerAilleurs);
      document.removeEventListener("focusin", fermerAilleurs);
    };
  });

  return (
    <aside class={styles.pied} aria-label={t("replyLater")}>
      <div
        ref={zone}
        class={styles.zone}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") ouvrir(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") ouvrir(false);
        }}
      >
        <button
          type="button"
          class={styles.bascule}
          ref={bouton}
          aria-expanded={ouverte() ? "true" : "false"}
          aria-label={`${t("replyLater")} ${props.pile.total}`}
          onClick={() => ouvrir(!ouverte())}
        >
          <Icone nom="reponseDifferee" libelle={t("replyLater")} />
          <Show when={!ouverte()}>
            <span class={styles.paquet} data-nombre={props.pile.fils.length}>
              <span class={styles.carte}>
                <Resume fil={props.pile.fils[0]} />
              </span>
            </span>
          </Show>
        </button>
        <Show when={ouverte()}>
          <a class={styles.acces} href={PILES[0].chemin}>
            {t("openStack")}
          </a>
          <div class={styles.cartes}>
            <For
              each={props.pile.fils}
              keyed={(fil) => `${fil.compte}:${fil.id}`}
            >
              {(fil) => {
                const chemin = () => `/fil/${encodeURIComponent(fil().id)}`;
                return (
                  <Show
                    when={props.ouvrir}
                    fallback={
                      <a
                        class={styles.carte}
                        href={chemin()}
                        aria-label={objetDe(fil())}
                        state={JSON.stringify({
                          retour: props.retour,
                          origine: PILES[0].marque,
                        })}
                      >
                        <Resume fil={fil()} />
                      </a>
                    }
                  >
                    {(naviguer) => (
                      <button
                        type="button"
                        class={styles.carte}
                        onClick={() => naviguer()(fil().compte, chemin())}
                      >
                        <Resume fil={fil()} />
                      </button>
                    )}
                  </Show>
                );
              }}
            </For>
          </div>
        </Show>
        <Show when={props.pile.total > props.pile.fils.length}>
          <span class={styles.nombre}>{props.pile.total}</span>
        </Show>
      </div>
    </aside>
  );
}
