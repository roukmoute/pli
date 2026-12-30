import { createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { lectureUnique } from "../sync/au-retour";
import { type ComptesLies, lireComptes } from "../sync/session";
import styles from "./repondeur.module.css";

type Boites = ComptesLies["boites"];

/** Le menu et le bandeau partagent la lecture des boîtes de la session. */
export function creerSuiviBoites(lire = lireComptes) {
  const [boites, retenir] = createSignal<Boites | null>();
  const [actives, afficher] = createSignal<Boites>([]);
  let minuterie: ReturnType<typeof setTimeout>;
  let derniere: object;
  function actualiser(boites: Boites) {
    clearTimeout(minuterie);
    const instant = Date.now() / 1000;
    let prochaine = Infinity;
    const enCours = boites.filter(({ absence }) => {
      if (!absence) return false;
      const { debut, fin } = absence;
      if (fin !== null && fin <= instant) return false;
      if (debut !== null && debut > instant) {
        prochaine = Math.min(prochaine, debut);
        return false;
      }
      if (fin !== null) prochaine = Math.min(prochaine, fin);
      return true;
    });
    afficher(enCours);
    if (Number.isFinite(prochaine)) {
      minuterie = setTimeout(
        () => actualiser(boites),
        Math.min(86400000, Math.ceil((prochaine - instant) * 1000)),
      );
    }
  }
  const lecture = lectureUnique(async () => {
    const demande = {};
    derniere = demande;
    if (boites() === null) retenir(undefined);
    try {
      const resultat = await lire();
      if (demande !== derniere) return;
      actualiser(resultat.boites);
      retenir(resultat.boites);
    } catch {
      if (demande === derniere) retenir(null);
    }
  });
  return {
    ...lecture,
    boites,
    actives,
    arreter() {
      derniere = {};
      clearTimeout(minuterie);
    },
  };
}

export function BandeauAbsence(props: {
  suivi: ReturnType<typeof creerSuiviBoites>;
  compte: number;
  toutes?: boolean;
}) {
  onSettled(() => {
    props.suivi.assurer();
  });
  const adresses = () =>
    props.suivi
      .actives()
      .filter((b) => props.toutes || b.id === props.compte)
      .map((b) => b.adresse)
      .join(", ");
  return (
    <Show when={adresses()}>
      {(liste) => (
        <a class={styles.bandeau} href="/absence">
          <Icone nom="absence" libelle={t("absenceTitle")} />
          <span>
            <strong>{t("autoReplyBanner")}</strong> {liste()}
          </span>
        </a>
      )}
    </Show>
  );
}
