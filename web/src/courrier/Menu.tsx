import { useLocation, useNavigate } from "@solidjs/router";
import {
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  useContext,
} from "solid-js";
import { en, fr, t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import type { Courrier, Dossier } from "../sync";
import { PILES } from "../sync/piles";
import { type Suivi, Workflows } from "../sync/workflows";
import styles from "./courrier.module.css";
import { GestionDossiers } from "./Dossiers";
import { usages } from "./noms";
import { normaliser } from "./texte";

interface Destination {
  titre: string;
  icone: NomIcone;
  lien?: string;
  synonymes?: string[];
}
// Traduites à chaque lecture : elles suivent la langue choisie.
const tuiles = (): Destination[] => [
  { titre: t("inbox"), icone: "reception", lien: "/reception" },
  { titre: t("feed"), icone: "flux", lien: "/flux" },
  { titre: t("paperTrail"), icone: "justificatifs", lien: "/justificatifs" },
  { titre: t(PILES[0].titre), icone: "reponseDifferee", lien: PILES[0].chemin },
  { titre: t(PILES[1].titre), icone: "epingle", lien: PILES[1].chemin },
  { titre: t("willBubbleUp"), icone: "bulles", lien: "/remontees" },
];
// Disponibles même si le serveur de courrier n’a pas encore livré ses dossiers.
const fichiers = (): Destination[] => [
  {
    titre: t("allFiles"),
    icone: "fichiers",
    lien: "/fichiers",
    synonymes: [
      fr.allFiles,
      en.allFiles,
      "pdf",
      fr.attachments,
      en.attachments,
      fr.attachment,
      fr.attachedFiles,
    ],
  },
  {
    titre: t("myFiles"),
    icone: "dossier",
    lien: "/fichiers/mes-fichiers",
    synonymes: [fr.myFiles, en.myFiles],
  },
];
function tableaux(suivi: Suivi | null): Destination[] {
  const liens: Destination[] = [
    { titre: t("allWorkflows"), icone: "workflow", lien: "/workflows" },
  ];
  if (!suivi) return liens;
  const boites = suivi.liste();
  for (const { boite, catalogue } of boites) {
    if (!catalogue) continue;
    for (const workflow of catalogue.liste)
      liens.push({
        titre:
          boites.length > 1
            ? `${workflow.nom} · ${boite.libelle || boite.adresse}`
            : workflow.nom,
        icone: "workflow",
        lien: `/workflows/${workflow.id}`,
      });
  }
  return liens;
}

const tri = (): Destination[] => [
  { titre: t("screener"), icone: "oui", lien: "/nouveaux-expediteurs" },
  {
    titre: t("screenHistory"),
    icone: "historique",
    lien: "/historique-du-tri",
  },
  { titre: t("rules"), icone: "regles", lien: "/regles" },
  { titre: t("recycling"), icone: "recyclage", lien: "/recyclage" },
];
// Ces vues ne dépendent d’aucun dossier de la messagerie.
const vues = (): Destination[] => [
  { titre: t("compose"), icone: "ecrire", lien: "/ecrire" },
  { titre: t("drafts"), icone: "brouillon", lien: "/brouillons" },
  { titre: t("sends"), icone: "envoi", lien: "/envois" },
  {
    titre: t("clips"),
    icone: "ciseaux",
    lien: "/clips",
    synonymes: ["extraits", "snippets"],
  },
];
// Les dossiers à rôle, dans l’ordre du menu, sous leur nom d’usage.
const roles = [
  ["sent", "transferer"],
  ["junk", "indesirables"],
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
  const usuels = vues().concat(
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
  return usuels;
}

function Rubrique(props: { titre: string }) {
  return (
    <summary>
      {props.titre}
      <span aria-hidden="true">
        <Icone nom="chevron" libelle={props.titre} />
      </span>
    </summary>
  );
}

export default function Menu(props: {
  courrier: Courrier;
  fermer: (rendreFocus: boolean) => void;
}) {
  const navigate = useNavigate();
  const lieu = useLocation();
  const chemin = () =>
    ["/", "/reception/boite"].includes(lieu.pathname)
      ? "/reception"
      : lieu.pathname;
  const [filtre, setFiltre] = createSignal("");
  const [saisie, commencerSaisie] = createSignal(false);
  const [gestion, gerer] = createSignal(false);
  let dialogue!: HTMLDialogElement;
  let champ!: HTMLInputElement;
  let liste!: HTMLDivElement;
  const dossiers = createMemo(() => {
    const etat = props.courrier.dossiers.etat();
    return etat.statut === "pret" ? etat.valeur : [];
  });
  const principales = createMemo(() =>
    tuiles().map((item, index) => ({ ...item, touche: String(index + 1) })),
  );
  const suivi = useContext(Workflows);
  const rubriques = createMemo(() => [
    { titre: t("files"), liens: fichiers() },
    { titre: t("menuMail"), liens: destinations(dossiers()) },
    { titre: t("menuSorting"), liens: tri() },
    { titre: t("workflows"), liens: tableaux(suivi) },
  ]);
  const personnels = createMemo<Destination[]>(() =>
    dossiers()
      .filter((d) => d.role === null)
      .map((d) => ({
        titre: d.path,
        icone: "dossier",
        lien: `/dossier/${d.id}`,
      })),
  );
  const terme = createMemo(() => normaliser(filtre()));
  const resultats = createMemo(() =>
    [
      ...principales(),
      ...rubriques().flatMap((r) => r.liens),
      ...personnels(),
    ].filter(({ titre, synonymes = [] }) =>
      [titre, ...synonymes].some((nom) => normaliser(nom).includes(terme())),
    ),
  );

  onSettled(() => {
    dialogue.showModal();
    champ.focus();
    void props.courrier.dossiers.charger();
  });

  function aller(lien: string) {
    props.fermer(false);
    navigate(lien, { scroll: false });
  }

  function clavier(e: KeyboardEvent) {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      props.fermer(true);
      return;
    }
    // Un clic explicite dans le champ permet de saisir aussi un nom commençant par un chiffre.
    const lien = terme()
      ? e.key === "Enter" &&
        e.target === champ &&
        resultats().find((item) => item.lien)?.lien
      : !saisie() && principales().find((item) => item.touche === e.key)?.lien;
    if (lien) {
      e.preventDefault();
      aller(lien);
    }
  }

  function entree(item: Destination, numero?: string) {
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
        aria-current={chemin() === lien ? "page" : undefined}
        aria-keyshortcuts={saisie() ? undefined : numero}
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
          aller(lien);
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
        onKeyDown={clavier}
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
        <p class={styles.indiceMenu}>
          {t("menuHint")} <kbd>H</kbd>
        </p>
        <div class={styles.rechercheMenu}>
          <Icone nom="recherche" libelle={t("destination")} />
          <input
            ref={champ}
            type="search"
            aria-label={t("destination")}
            placeholder={t("menuFilter")}
            value={filtre()}
            onPointerDown={() => commencerSaisie(true)}
            onInput={(e) => {
              const texte = e.currentTarget.value;
              commencerSaisie(Boolean(texte));
              setFiltre(texte);
              liste.scrollTop = 0;
            }}
          />
          <button
            type="button"
            aria-label={t("closeMenu")}
            onClick={() => props.fermer(true)}
          >
            <Icone nom="fermer" libelle={t("closeMenu")} />
          </button>
        </div>
        <div class={styles.defilementMenu} ref={liste}>
          {/* Masquer le menu pendant le filtrage garde les rubriques dans leur état. */}
          <div hidden={Boolean(terme())}>
            <div class={styles.tuiles}>
              <For each={principales()}>
                {(item) => entree(item, item.touche)}
              </For>
            </div>
            <For each={rubriques()} keyed={(rubrique) => rubrique.titre}>
              {(rubrique) => (
                <details open>
                  <Rubrique titre={rubrique().titre} />
                  <For each={rubrique().liens}>{(item) => entree(item)}</For>
                </details>
              )}
            </For>
            <details open>
              <Rubrique titre={t("folders")} />
              <button
                type="button"
                class={styles.destination}
                onClick={() => gerer(true)}
              >
                <span aria-hidden="true">
                  <Icone nom="reglages" libelle={t("manageFolders")} />
                </span>
                {t("manageFolders")}
              </button>
              <For each={personnels()}>{(item) => entree(item)}</For>
            </details>
          </div>
          <Show when={terme()}>
            <For
              each={resultats()}
              fallback={<p role="status">{t("emptyFilter")}</p>}
            >
              {(item) => entree(item)}
            </For>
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
        </div>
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
