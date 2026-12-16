import { createSignal, For, onSettled, Show } from "solid-js";
import { IndiceTouche } from "../clavier/barre-selection";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { filsDe, fusionnerFils } from "../sync/fenetre";
import { CHEMIN_A_LA_SUITE, PILES, type Pile } from "../sync/piles";
import type { Courrier, Vue } from "../sync/vues";
import { objetDe } from "./Ligne";
import styles from "./piles.module.css";

export function CommandesPile(props: {
  courrier: Courrier;
  fil: string;
  vue: Vue;
  marque?: Pile;
}) {
  const [enCours, attendre] = createSignal<{ marque?: Pile }>();
  const [refuse, refuser] = createSignal(false);
  const marque = () => {
    const commande = enCours();
    return commande
      ? commande.marque
      : props.courrier.piles.marque(props.fil, props.marque);
  };
  // Au clavier, le focus n’est pas sur le bouton : l’annonce dit ce que la touche a fait.
  async function basculer(pile: Pile, annoncer = false) {
    if (enCours()) return;
    const retirer = marque() === pile;
    const nom = PILES.find((p) => p.marque === pile)?.titre;
    if (annoncer && nom)
      annonces.annoncer(
        `${t(retirer ? "stackRemoved" : "stackAdded")} ${t(nom)}`,
      );
    refuser(false);
    attendre({ marque: retirer ? undefined : pile });
    try {
      const refus = await props.courrier.piles.changer(
        props.vue,
        props.fil,
        pile,
        retirer,
      );
      refuser(refus.includes(props.fil));
    } finally {
      attendre(undefined);
    }
  }
  // L et A, hors des champs de saisie, valent un clic sur la pile.
  onSettled(() => {
    const retraits = PILES.map((p) =>
      clavier.lier(p.marque, () => void basculer(p.marque, true)),
    );
    return () => {
      for (const retirer of retraits) retirer();
    };
  });
  return (
    <>
      <For each={PILES}>
        {(p) => (
          <button
            type="button"
            aria-label={t(p.action)}
            aria-pressed={marque() === p.marque ? "true" : "false"}
            aria-keyshortcuts={p.touche.toUpperCase()}
            onClick={() => void basculer(p.marque)}
          >
            <Icone nom={p.icone} libelle={t(p.action)} />
            <span class={styles.libelleIcone}>{t(p.court)}</span>
            <IndiceTouche nom={p.marque} />
          </button>
        )}
      </For>
      <Show when={refuse()}>
        <span role="alert">{t("stackError")}</span>
      </Show>
    </>
  );
}

function ApercuPile(props: {
  courrier: Courrier;
  pile: (typeof PILES)[number];
  total: number;
}) {
  const entree = () => props.courrier.obtenirVue(props.pile.marque);
  const [ouverte, ouvrir] = createSignal(false);
  const contenu = () => {
    const etat = entree().etat();
    if (etat.statut === "pret") return etat.valeur;
  };
  return (
    <details
      class={styles.pile}
      onToggle={(e) => {
        const visible = e.currentTarget.open;
        ouvrir(visible);
        if (visible) void entree().charger();
      }}
    >
      <summary>
        {t(props.pile.titre)} <strong>{props.total}</strong>
      </summary>
      <Show when={ouverte()}>
        <Show
          when={contenu()}
          fallback={
            <Show
              when={entree().etat().statut === "erreur"}
              fallback={<p role="status">{t("listLoading")}</p>}
            >
              <button type="button" onClick={() => void entree().charger()}>
                {t("retry")}
              </button>
            </Show>
          }
        >
          {(page) => (
            <>
              <ul>
                <For
                  each={fusionnerFils(filsDe(page()))}
                  keyed={(fil) => fil.id}
                >
                  {(fil) => (
                    <li>
                      <a
                        href={`/fil/${encodeURIComponent(fil().id)}`}
                        state={JSON.stringify({
                          retour: "/reception",
                          origine: props.pile.marque,
                        })}
                      >
                        {objetDe(fil())}
                      </a>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={page().curseur_suivant}>
                <button
                  type="button"
                  onClick={() => void entree().suite.charger()}
                >
                  {t("moreThreads")}
                </button>
              </Show>
            </>
          )}
        </Show>
        <a class={styles.page} href={props.pile.chemin}>
          {t("openStack")}
        </a>
        <Show when={props.pile.marque === "repondre_plus_tard" && props.total}>
          <a class={styles.page} href={CHEMIN_A_LA_SUITE}>
            {t("replyInOrder")}
          </a>
        </Show>
      </Show>
    </details>
  );
}

export function PilesReception(props: {
  courrier: Courrier;
  totaux?: Record<Pile, number>;
}) {
  return (
    <section class={styles.piles} aria-label={t("stacks")}>
      <For each={PILES}>
        {(pile) => (
          <ApercuPile
            courrier={props.courrier}
            pile={pile}
            total={props.totaux?.[pile.marque] ?? 0}
          />
        )}
      </For>
    </section>
  );
}
