import {
  createEffect,
  createSignal,
  onCleanup,
  Show,
  useContext,
} from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { ApiError, request } from "../sync/api";
import { ConfirmerGeste } from "./Confirmation";
import styles from "./clips.module.css";
import lecture from "./lecture.module.css";

type Extrait = { texte: string; x: number; y: number; haut: number };

/** Les coordonnées de la sélection sont relatives au cadre de la lettre. */
function extrait(cadre: HTMLIFrameElement, doc: Document): Extrait | undefined {
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed) return;
  const texte = selection.toString().trim();
  if (!texte) return;
  const zone = selection.getRangeAt(0).getBoundingClientRect();
  const origine = cadre.getBoundingClientRect();
  return {
    texte,
    x: origine.left + zone.left + zone.width / 2,
    y: origine.top + zone.bottom,
    haut: origine.top + zone.top,
  };
}

// WebKit bloque même les écouteurs posés par le parent dans un cadre sans
// scripts. Pendant le focus uniquement, lire la sélection depuis la page de Pli.
function observerWebKit(
  cadre: HTMLIFrameElement,
  doc: Document,
  selectionner: () => void,
  fermer: () => void,
) {
  let minuterie: number | undefined;
  function suivre() {
    if (document.activeElement !== cadre) return;
    window.clearInterval(minuterie);
    let derniere: Range | undefined;
    let haut = doc.documentElement.scrollTop;
    minuterie = window.setInterval(() => {
      if (document.activeElement !== cadre) {
        window.clearInterval(minuterie);
        fermer();
        return;
      }
      const selection = doc.getSelection();
      const plage = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
      if (plage !== derniere) selectionner();
      else if (haut !== doc.documentElement.scrollTop) fermer();
      derniere = plage;
      haut = doc.documentElement.scrollTop;
    }, 120);
  }
  window.addEventListener("blur", suivre);
  suivre();
  return () => {
    window.removeEventListener("blur", suivre);
    window.clearInterval(minuterie);
  };
}

/** Seul le lecteur observe la sélection. Aucun script ne tourne dans la lettre. */
export function CadreLettre(props: {
  id: string;
  document: { sandbox: string; srcdoc: string };
  hauteur: string;
  apercu?: boolean;
  requete?: typeof request;
}) {
  const preparer = useContext(ConfirmerGeste);
  const [choix, choisir] = createSignal<Extrait>();
  const [enCours, attendre] = createSignal(false);
  let arreter: (() => void) | undefined;
  let bouton!: HTMLButtonElement;
  const fermer = () => choisir(undefined);
  onCleanup(() => arreter?.());

  function ecouter(cadre: HTMLIFrameElement) {
    arreter?.();
    fermer();
    const doc = cadre.contentDocument;
    if (!doc) return;
    const selectionner = () => choisir(extrait(cadre, doc));
    if (navigator.vendor.startsWith("Apple")) {
      arreter = observerWebKit(cadre, doc, selectionner, () => {
        if (document.activeElement !== bouton) fermer();
      });
      return;
    }
    function touche(e: KeyboardEvent) {
      if (e.key === "Escape") fermer();
      if (e.key === "Tab" && !e.shiftKey && choix()) {
        e.preventDefault();
        bouton.focus({ preventScroll: true });
      }
    }
    doc.addEventListener("selectionchange", selectionner);
    doc.addEventListener("keydown", touche);
    doc.addEventListener("scroll", fermer, true);
    arreter = () => {
      doc.removeEventListener("selectionchange", selectionner);
      doc.removeEventListener("keydown", touche);
      doc.removeEventListener("scroll", fermer, true);
    };
  }

  // Les lettres repliées et les longues listes du Flux n'écoutent pas la page.
  createEffect(
    () => Boolean(choix()),
    (actif) => {
      if (!actif) return;
      function ailleurs(e: Event) {
        if (!bouton.contains(e.target as Node)) fermer();
      }
      window.addEventListener("scroll", fermer, true);
      window.addEventListener("resize", fermer);
      document.addEventListener("pointerdown", ailleurs);
      return () => {
        window.removeEventListener("scroll", fermer, true);
        window.removeEventListener("resize", fermer);
        document.removeEventListener("pointerdown", ailleurs);
      };
    },
  );

  async function enregistrer(choix: Extrait) {
    const confirmer = preparer();
    attendre(true);
    try {
      await (props.requete ?? request)("/clips", "POST", {
        message: props.id,
        texte: choix.texte,
      });
      confirmer({ avis: "clipSaved" });
      fermer();
    } catch (e) {
      confirmer({
        avis:
          e instanceof ApiError && e.code === "extrait_invalide"
            ? "clipTooLong"
            : "clipSaveError",
      });
    } finally {
      attendre(false);
    }
  }

  return (
    <>
      <iframe
        class={props.apercu ? lecture.apercu : lecture.corps}
        tabindex={props.apercu ? "-1" : undefined}
        data-hauteur={props.hauteur}
        title={t(props.apercu ? "bodyPreview" : "body")}
        sandbox={
          props.apercu
            ? props.document.sandbox
            : `allow-same-origin ${props.document.sandbox}`.trim()
        }
        referrerpolicy="no-referrer"
        onLoad={(e) => {
          if (!props.apercu) ecouter(e.currentTarget);
        }}
        srcdoc={props.document.srcdoc}
      />
      <Show when={choix()} keyed>
        {(passage) => (
          <button
            type="button"
            ref={(element) => {
              bouton = element;
              element.style.setProperty("--centre", `${passage.x}px`);
              const dessus = passage.y + 60 > window.innerHeight;
              element.toggleAttribute("data-dessus", dessus);
              element.style.setProperty(
                "--bord",
                `${dessus ? passage.haut : passage.y}px`,
              );
            }}
            class={styles.enregistrer}
            disabled={enCours()}
            onPointerDown={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (e.key === "Escape") fermer();
            }}
            onClick={() => void enregistrer(passage)}
          >
            <span aria-hidden="true">
              <Icone nom="ciseaux" libelle={t("saveClip")} />
            </span>
            {t("saveClip")}
          </button>
        )}
      </Show>
    </>
  );
}
