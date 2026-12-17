import { useNavigate } from "@solidjs/router";
import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import type { Courrier, Dossier } from "../sync";
import { PILES } from "../sync/piles";
import styles from "./courrier.module.css";
import { GestionDossiers } from "./Dossiers";
import { usages } from "./noms";
import { normaliser } from "./texte";

interface Destination {
  titre: string;
  icone: NomIcone;
  lien?: string;
}
// Traduites à chaque lecture : elles suivent la langue choisie.
const tuiles = (): Destination[] => [
  { titre: t("inbox"), icone: "reception", lien: "/reception" },
  { titre: t("feed"), icone: "flux", lien: "/flux" },
  { titre: t("paperTrail"), icone: "justificatifs", lien: "/justificatifs" },
  ...PILES.map((p) => ({ titre: t(p.titre), icone: p.icone, lien: p.chemin })),
  { titre: t("files"), icone: "pieceJointe", lien: "/fichiers" },
];
// La rédaction et ses brouillons ne dépendent d’aucun dossier de la messagerie.
const redaction = (): Destination[] => [
  { titre: t("compose"), icone: "ecrire", lien: "/ecrire" },
  { titre: t("drafts"), icone: "brouillon", lien: "/brouillons" },
  { titre: t("sends"), icone: "envoi", lien: "/envois" },
  { titre: t("willBubbleUp"), icone: "remonter", lien: "/remontees" },
];
// Les dossiers à rôle, dans l’ordre du menu, sous leur nom d’usage.
const roles = [
  ["sent", "transferer"],
  ["archive", "archive"],
  ["junk", "dossier"],
  ["trash", "corbeille"],
] as const;

/** Un point du fond d’une fenêtre modale tombe hors de son cadre. */
export function horsDe(
  element: Element,
  point: { clientX: number; clientY: number },
) {
  const cadre = element.getBoundingClientRect();
  return (
    point.clientX < cadre.left ||
    point.clientX > cadre.right ||
    point.clientY < cadre.top ||
    point.clientY > cadre.bottom
  );
}

function destinations(dossiers: Dossier[]): Destination[] {
  const usuels = redaction().concat(
    roles.map(([role, icone]) => {
      const dossier = dossiers.find((d) => d.role === role);
      return {
        titre: t(usages[role]),
        icone,
        lien: dossier && `/dossier/${dossier.id}`,
      };
    }),
  );
  // Les favoris suivent les dossiers à rôle, devant les dossiers personnels.
  usuels.push({ titre: t("favorites"), icone: "etoile", lien: "/favoris" });
  return usuels.concat(
    dossiers
      .filter((d) => d.role === null)
      .map((d) => ({
        titre: d.path,
        icone: "dossier" as const,
        lien: `/dossier/${d.id}`,
      })),
  );
}

export default function Menu(props: {
  courrier: Courrier;
  fermer: (rendreFocus: boolean) => void;
}) {
  const navigate = useNavigate();
  const [filtre, setFiltre] = createSignal("");
  const [gestion, gerer] = createSignal(false);
  let dialogue!: HTMLDialogElement;
  let champ!: HTMLInputElement;
  const dossiers = () => {
    const etat = props.courrier.dossiers.etat();
    return etat.statut === "pret" ? etat.valeur : [];
  };
  const garder = (item: Destination) =>
    normaliser(item.titre).includes(normaliser(filtre()));
  const principales = () => tuiles().filter(garder);
  const secondaires = () => destinations(dossiers()).filter(garder);

  onSettled(() => {
    dialogue.showModal();
    champ.focus();
    void props.courrier.dossiers.charger();
  });

  function entree(item: Destination) {
    const contenu = (
      <>
        <Icone nom={item.icone} libelle={item.titre} />
        <span>{item.titre}</span>
      </>
    );
    if (!item.lien)
      return (
        <button
          type="button"
          disabled
          class={styles.destination}
          aria-label={item.titre}
        >
          {contenu}
        </button>
      );
    const lien = item.lien;
    return (
      <a
        class={styles.destination}
        href={lien}
        aria-label={item.titre}
        onClick={(e) => {
          if (
            e.button !== 0 ||
            e.ctrlKey ||
            e.metaKey ||
            e.altKey ||
            e.shiftKey
          )
            return;
          e.preventDefault();
          props.fermer(false);
          navigate(lien, { scroll: false });
        }}
      >
        {contenu}
      </a>
    );
  }

  return (
    <>
      <dialog
        ref={dialogue}
        class={styles.menu}
        aria-label={t("menu")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            props.fermer(true);
          }
        }}
        onCancel={(e) => {
          e.preventDefault();
          props.fermer(true);
        }}
        onClick={(e) => {
          // Un toucher sur le fond, hors du panneau, le ferme.
          if (e.target === e.currentTarget && horsDe(e.currentTarget, e))
            props.fermer(true);
        }}
      >
        <div class={styles.rechercheMenu}>
          <Icone nom="recherche" libelle={t("destination")} />
          <input
            ref={champ}
            type="search"
            aria-label={t("destination")}
            placeholder={t("destination")}
            value={filtre()}
            onInput={(e) => setFiltre(e.currentTarget.value)}
          />
          <button
            type="button"
            aria-label={t("closeMenu")}
            onClick={() => props.fermer(true)}
          >
            <Icone nom="fermer" libelle={t("closeMenu")} />
          </button>
        </div>
        <div class={styles.tuiles}>
          <For each={principales()}>{entree}</For>
        </div>
        <div class={styles.dossiers}>
          <For each={secondaires()}>{entree}</For>
        </div>
        <button type="button" class={styles.gerer} onClick={() => gerer(true)}>
          {t("manageFolders")}
        </button>
        <Show when={!principales().length && !secondaires().length}>
          <p role="status">{t("emptyFilter")}</p>
        </Show>
        <Show when={props.courrier.dossiers.etat().statut === "erreur"}>
          <p role="status">
            {t("foldersError")}{" "}
            <button
              type="button"
              onClick={() => void props.courrier.dossiers.charger()}
            >
              {t("retry")}
            </button>
          </p>
        </Show>
      </dialog>
      <Show when={gestion()}>
        <GestionDossiers
          arborescence={props.courrier.arborescence}
          fermer={() => gerer(false)}
        />
      </Show>
    </>
  );
}
