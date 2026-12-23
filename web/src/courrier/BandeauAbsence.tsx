import { createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { lectureUnique } from "../sync/au-retour";
import { type ComptesLies, lireComptes } from "../sync/session";
import styles from "./repondeur.module.css";

type Boites = ComptesLies["boites"];

/** Le serveur décide de l’envoi. Le bandeau suit les mêmes bornes, sans interroger Pli à chaque retour d’un fil. */
export function creerSuiviAbsence(lire = lireComptes) {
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
    try {
      const { boites } = await lire();
      if (demande === derniere) actualiser(boites);
    } catch {
      /* Une panne de lecture ne bloque pas la Réception. */
    }
  });
  return {
    ...lecture,
    actives,
    arreter() {
      derniere = {};
      clearTimeout(minuterie);
    },
  };
}

export function BandeauAbsence(props: {
  suivi: ReturnType<typeof creerSuiviAbsence>;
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
