import { useLocation, useNavigate } from "@solidjs/router";
import {
  createEffect,
  createSignal,
  For,
  Loading,
  lazy,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { t } from "../i18n";
import {
  type DemandeGalerie,
  ecrireDemande,
  FAMILLES,
  type Famille,
  lireDemande,
  lireGalerie,
  type PageGalerie,
  type PieceGalerie,
  servirPiece,
  TRIS,
  type Tri,
} from "../sync/fichiers";
import { lirePiece } from "../sync/lecture";
import { importerFichier } from "../sync/mes-fichiers";
import layout from "./courrier.module.css";
import styles from "./fichiers.module.css";
import { dates } from "./Ligne";
import { MesFichiers } from "./MesFichiers";
import { APERCUS, CopieConservee, enregistrer } from "./PiecesRecues";
import { messageMesFichiers } from "./refus-fichiers";
import { cheminLettre } from "./suivi";
import { ecrireTaille } from "./taille";

const LecteurPiece = lazy(() => import("./LecteurPiece"));

// Distance à la zone visible sous laquelle une miniature, ou la page suivante, se charge.
const APPROCHE = "600px 0px";

const FAMILLE = {
  image: "familyImage",
  pdf: "familyPdf",
  document: "familyDocument",
  tableur: "familyTableur",
  presentation: "familyPresentation",
  archive: "familyArchive",
  audio: "familyAudio",
  video: "familyVideo",
  autre: "familyAutre",
} as const satisfies Record<Famille, string>;

const TRI = {
  date: "sortDate",
  nom: "sortName",
  taille: "sortSize",
} as const satisfies Record<Tri, string>;

/**
 * Miniature d’une image, lue à l’approche de la zone visible. Sa place est réservée :
 * une lecture lente ne déplace ni ne retarde le texte de la carte.
 */
function Vignette(props: { piece: PieceGalerie }) {
  const [image, garder] = createSignal<string>();
  let zone!: HTMLDivElement;
  onSettled(() => {
    if (!APERCUS.includes(props.piece.mime) || props.piece.type !== "image")
      return;
    const arret = new AbortController();
    const veille = new IntersectionObserver(
      (entrees) => {
        if (!entrees.some((entree) => entree.isIntersecting)) return;
        veille.disconnect();
        void servirPiece(props.piece, arret.signal)
          .then((servie) =>
            lirePiece(
              props.piece.message,
              servie,
              () => undefined,
              arret.signal,
            ),
          )
          .then(
            (fichier) => garder(URL.createObjectURL(fichier)),
            () => undefined,
          );
      },
      { rootMargin: APPROCHE },
    );
    veille.observe(zone);
    return () => {
      veille.disconnect();
      arret.abort();
      const adresse = image();
      if (adresse) URL.revokeObjectURL(adresse);
    };
  });
  return (
    <div
      ref={zone}
      class={styles.vignette}
      data-type={props.piece.type}
      aria-hidden="true"
    >
      <Show
        when={image()}
        fallback={<span>{t(FAMILLE[props.piece.type])}</span>}
      >
        {(adresse) => <img src={adresse()} alt="" />}
      </Show>
    </div>
  );
}

type Lecture = "repos" | "lecture" | "echec";

/** Carte d’une pièce : ce qu’elle est, d’où elle vient, et de quoi la voir ou la garder. */
function Carte(props: {
  piece: PieceGalerie;
  retour: string;
  apresCopie: (id: string) => void;
}) {
  const [lecture, changer] = createSignal<Lecture>("repos");
  const [apercu, montrer] = createSignal<Blob>();
  // Ce que la copie dans « Mes fichiers » a donné : son nom, ou la raison du refus.
  const [copie, conclure] = createSignal<{ rangee?: string; refus?: string }>();
  const nom = () => props.piece.nom || t("attachment");
  const expediteur = () =>
    props.piece.expediteur.nom || props.piece.expediteur.adresse || "";
  // Une lecture à la fois. Le serveur ouvre la lettre source s’il ne l’a pas encore lue.
  async function lire(suite: "telecharger" | "apercu" | "conserver") {
    if (lecture() === "lecture") return;
    changer("lecture");
    conclure(undefined);
    let fichier: Blob;
    let servi: string;
    try {
      const servie = await servirPiece(props.piece);
      fichier = await lirePiece(props.piece.message, servie, () => undefined);
      servi = servie.servi;
    } catch {
      return changer("echec");
    }
    changer("repos");
    if (suite === "conserver") return conserver(fichier);
    if (suite === "apercu" && APERCUS.includes(servi)) montrer(fichier);
    else enregistrer(fichier, nom());
  }
  // La copie rejoint la racine de « Mes fichiers » ; un nom pris y devient « nom (2) ».
  async function conserver(fichier: Blob) {
    try {
      const copie = await importerFichier(fichier, nom());
      conclure({ rangee: copie.nom });
      props.apresCopie(copie.id);
    } catch (erreur) {
      conclure({ refus: messageMesFichiers(erreur) });
    }
  }
  return (
    <li class={styles.carte}>
      <Vignette piece={props.piece} />
      <div class={styles.infos}>
        <strong class={styles.nom} title={nom()}>
          {nom()}
        </strong>
        <span>
          {t(FAMILLE[props.piece.type])} · {ecrireTaille(props.piece.taille)} ·{" "}
          {dates().format(props.piece.date * 1000)}
        </span>
        <span class={styles.expediteur}>{expediteur()}</span>
      </div>
      <div class={styles.commandes}>
        <a
          href={cheminLettre(props.piece.fil, props.piece.message)}
          state={JSON.stringify({ retour: props.retour })}
          aria-label={`${t("showSource")} ${nom()}`}
        >
          {t("showSource")}
        </a>
        <Show when={APERCUS.includes(props.piece.mime)}>
          <button
            type="button"
            aria-label={`${t("preview")} ${nom()}`}
            disabled={lecture() === "lecture"}
            onClick={() => void lire("apercu")}
          >
            {t("preview")}
          </button>
        </Show>
        <button
          type="button"
          aria-label={`${t("download")} ${nom()}`}
          disabled={lecture() === "lecture"}
          onClick={() => void lire("telecharger")}
        >
          {t("download")}
        </button>
        <button
          type="button"
          aria-label={`${t("myFilesKeepCopy")} : ${nom()}`}
          disabled={lecture() === "lecture"}
          onClick={() => void lire("conserver")}
        >
          {t("myFilesKeepCopy")}
        </button>
      </div>
      <Show when={lecture() === "echec"}>
        <p role="alert">{t("downloadFailed")}</p>
      </Show>
      <Show when={copie()?.rangee}>
        {(rangee) => <CopieConservee nom={rangee()} />}
      </Show>
      <Show when={copie()?.refus}>
        {(message) => <p role="alert">{message()}</p>}
      </Show>
      <Show when={apercu()}>
        {(fichier) => (
          <Loading fallback={<p role="status">{t("previewLoading")}</p>}>
            <LecteurPiece
              nom={nom()}
              fichier={fichier()}
              fermer={() => montrer(undefined)}
            />
          </Loading>
        )}
      </Show>
    </li>
  );
}

/**
 * Galerie « Pièces du courrier ». Les filtres vivent dans l’adresse de la page : le
 * retour depuis une lettre source retrouve la même galerie.
 */
function Galerie(props: {
  apresCopie: (id: string) => void;
  courrierSeul: boolean;
}) {
  const lieu = useLocation();
  const naviguer = useNavigate();
  const demande = () => lireDemande(lieu.search);
  const [pages, garder] = createSignal<PageGalerie[]>([]);
  const [etat, changer] = createSignal<"chargement" | "pret" | "erreur">(
    "chargement",
  );
  let arret = new AbortController();
  // Dernière demande choisie : elle devance l’adresse de la page, qui la rejoint ensuite.
  let voulue = demande();
  let bas!: HTMLDivElement;
  const suivante = () => pages().at(-1)?.curseur_suivant;

  // Chaque demande remplace la précédente ; une page arrive après celles déjà là.
  async function charger(curseur?: string | null) {
    arret.abort();
    const controle = new AbortController();
    arret = controle;
    changer("chargement");
    try {
      const page = await lireGalerie(demande(), curseur, controle.signal);
      if (arret !== controle) return;
      garder((avant) => (curseur ? [...avant, page] : [page]));
      changer("pret");
    } catch {
      if (arret === controle) changer("erreur");
    }
  }
  createEffect(
    () => ecrireDemande(demande()),
    () => {
      voulue = demande();
      garder([]);
      void charger();
    },
  );
  onCleanup(() => arret.abort());
  onSettled(() => {
    const veille = new IntersectionObserver(
      (entrees) => {
        const curseur = suivante();
        if (
          entrees.some((e) => e.isIntersecting) &&
          etat() === "pret" &&
          curseur
        )
          void charger(curseur);
      },
      { rootMargin: APPROCHE },
    );
    veille.observe(bas);
    return () => veille.disconnect();
  });

  // Deux choix rapprochés se cumulent, même avant que l’adresse de la page ne suive.
  function filtrer(changement: Partial<DemandeGalerie>) {
    const suite = { ...voulue, ...changement };
    voulue = suite;
    const parametres = new URLSearchParams(ecrireDemande(suite));
    if (props.courrierSeul) parametres.set("source", "courrier");
    naviguer(parametres.size ? `/fichiers?${parametres}` : "/fichiers", {
      replace: true,
      scroll: false,
    });
  }
  // L’expéditeur choisi reste proposé, même absent des pièces de cette famille. Chaque
  // option dit si elle est choisie : la liste se refait à l’arrivée de chaque page, et
  // sans option choisie, la première, « Tous », s’affiche.
  const expediteurs = () => {
    const proposes = pages()
      .slice(0, 1)
      .flatMap((page) => page.expediteurs)
      .map(({ adresse, nom }) => ({ adresse, nom }));
    const choisi = demande().expediteur;
    return choisi && !proposes.some((e) => e.adresse === choisi)
      ? [...proposes, { adresse: choisi, nom: null }]
      : proposes;
  };
  const pieces = () => pages().flatMap((page) => page.pieces);
  const filtree = () => Boolean(demande().type || demande().expediteur);
  const retour = () => `/fichiers${lieu.search}`;

  return (
    <>
      <div class={styles.filtres}>
        <label>
          {t("fileType")}
          <select
            aria-label={t("fileType")}
            onChange={(e) =>
              filtrer({
                type: (e.currentTarget.value || undefined) as
                  | Famille
                  | undefined,
              })
            }
          >
            <option value="">{t("allTypes")}</option>
            <For each={FAMILLES}>
              {(famille) => (
                <option value={famille} selected={famille === demande().type}>
                  {t(FAMILLE[famille])}
                </option>
              )}
            </For>
          </select>
        </label>
        <label>
          {t("sender")}
          <select
            aria-label={t("sender")}
            onChange={(e) =>
              filtrer({ expediteur: e.currentTarget.value || undefined })
            }
          >
            <option value="">{t("allSenders")}</option>
            <For each={expediteurs()}>
              {(e) => (
                <option
                  value={e.adresse}
                  selected={e.adresse === demande().expediteur}
                >
                  {e.nom ? `${e.nom} (${e.adresse})` : e.adresse}
                </option>
              )}
            </For>
          </select>
        </label>
        <label>
          {t("sortBy")}
          <select
            aria-label={t("sortBy")}
            value={demande().tri}
            onChange={(e) => filtrer({ tri: e.currentTarget.value as Tri })}
          >
            <For each={TRIS}>
              {(tri) => <option value={tri}>{t(TRI[tri])}</option>}
            </For>
          </select>
        </label>
      </div>
      <Show
        when={pieces().length}
        fallback={
          <Show when={etat() === "pret"}>
            <p role="status">
              {filtree() ? t("noResults") : t("noAttachments")}
            </p>
          </Show>
        }
      >
        <ul class={styles.galerie} aria-label={t("attachments")}>
          <For each={pieces()}>
            {(piece) => (
              <Carte
                piece={piece}
                retour={retour()}
                apresCopie={props.apresCopie}
              />
            )}
          </For>
        </ul>
      </Show>
      <div ref={bas}>
        <Show when={etat() === "chargement"}>
          <p role="status">{t("attachmentsLoading")}</p>
        </Show>
        <Show when={etat() === "erreur"}>
          <p role="alert">
            {t("attachmentsError")}{" "}
            <button type="button" onClick={() => void charger(suivante())}>
              {t("retry")}
            </button>
          </p>
        </Show>
        <Show when={etat() === "pret" && suivante()}>
          {(curseur) => (
            <button
              type="button"
              class={styles.suite}
              onClick={() => void charger(curseur())}
            >
              {t("moreAttachments")}
            </button>
          )}
        </Show>
      </div>
    </>
  );
}

/** La vue d’ensemble garde les copies de la boîte distinctes des originaux du courrier. */
export default function EcranFichiers(props: { adresse: string }) {
  const lieu = useLocation();
  const mesFichiers = () => lieu.pathname === "/fichiers/mes-fichiers";
  const courrierSeul = () =>
    new URLSearchParams(lieu.search).get("source") === "courrier";
  const [derniereCopie, noterCopie] = createSignal<string>();
  return (
    <main class={`${layout.defilement} ${styles.page}`}>
      <div class={`${layout.colonne} ${styles.contenu}`}>
        <header class={layout.enteteListe}>
          <h1>{t("files")}</h1>
        </header>
        <p class={styles.boite}>
          <bdi>{props.adresse}</bdi>
        </p>
        <nav class={styles.onglets} aria-label={t("filesSections")}>
          <a
            href="/fichiers"
            replace
            aria-current={
              !mesFichiers() && !courrierSeul() ? "page" : undefined
            }
          >
            {t("allFiles")}
          </a>
          <a
            href="/fichiers/mes-fichiers"
            replace
            aria-current={mesFichiers() ? "page" : undefined}
          >
            {t("myFiles")}
          </a>
          <a
            href="/fichiers?source=courrier"
            replace
            aria-current={courrierSeul() && !mesFichiers() ? "page" : undefined}
          >
            {t("attachments")}
          </a>
        </nav>
        <Show when={!mesFichiers()} fallback={<MesFichiers />}>
          <Show when={!courrierSeul()}>
            <MesFichiers apercu derniereCopie={derniereCopie()} />
            <h2 class={styles.rubrique}>{t("attachments")}</h2>
          </Show>
          <Galerie courrierSeul={courrierSeul()} apresCopie={noterCopie} />
        </Show>
      </div>
    </main>
  );
}
