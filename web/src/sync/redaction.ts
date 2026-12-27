import { createSignal } from "solid-js";
import { t } from "../i18n";
import { ApiError } from "./api";
import {
  abandonnerBrouillon,
  type Brouillon,
  type Contenu,
  type Depot,
  enregistrerBrouillon,
  envoyerMorceau,
  type GenreReponse,
  lireBrouillon,
  listerBrouillons,
  type Origine,
  type PieceReprise,
  preparerReponse,
  retirerPiece,
} from "./brouillons-api";
import {
  type BrouillonsLocaux,
  brouillonsLocaux,
  type Saisie,
} from "./brouillons-locaux";
import type { CacheDisque } from "./cache";
import { creerEnvoi } from "./envoi";
import { joindreDepuisKdrive } from "./kdrive";
import { joindreCopie } from "./mes-fichiers";
import { delaiDeReleve, pause } from "./operations";
import { creerPieces } from "./pieces";
import { ressource } from "./ressource";
import { sauvegardeBrouillon } from "./sauvegarde-brouillon";

/** Ouverture d’un brouillon déjà enregistré. Un nouveau message est prêt d’emblée. */
export type EtatRedaction = "chargement" | "introuvable" | "erreur" | "pret";
/**
 * Sort de ce qui est à l’écran : rien à enregistrer, saisie à enregistrer, envoi au
 * serveur, issue du dépôt dans la messagerie, version refusée ou envoi échoué.
 */
export type Suivi =
  | "neuf"
  | "modifie"
  | "synchronisation"
  | "local"
  | "envoi"
  | Depot
  | "perime"
  | "erreur";

const api = {
  lister: listerBrouillons,
  lire: lireBrouillon,
  enregistrer: enregistrerBrouillon,
  abandonner: abandonnerBrouillon,
  preparer: preparerReponse,
  envoyerMorceau,
  retirerPiece,
};
type Api = typeof api;

const VIDE: Contenu = {
  destinataires: { to: [], cc: [], bcc: [] },
  objet: "",
  texte: "",
  html: "",
};

/** Ce qu’un brouillon tient de la lettre à laquelle il répond ou qu’il transfère. */
interface Liens {
  origine: Origine | null;
  pieces: PieceReprise[];
}

/** Identité d’un brouillon enregistré, avec le nom affiché qu’il a pris. */
export interface Expediteur {
  adresse: string;
  nom: string;
}

/** Contenu de départ d’un nouveau message, lu dans les réglages de la boîte. */
export type Modele = () => Promise<Contenu | undefined>;

function pourCorrespondant(
  modele: Modele | undefined,
  address: string,
  name: string,
): Modele {
  return async () => ({
    ...((await modele?.().catch(() => undefined)) ?? VIDE),
    destinataires: { to: [{ address, name: name || null }], cc: [], bcc: [] },
  });
}

/** L’état synchrone sert aux requêtes concurrentes. Les signaux publient le même état à l’écran. */
function documentDe(
  id: string,
  connue: boolean,
  prepare: boolean,
  base: Brouillon | undefined,
  /** Un nouveau message qui attend son contenu de départ. */
  attendu: boolean,
) {
  const [identifiant, identifier] = createSignal(id);
  const [conflit, signalerConflit] = createSignal(Boolean(base?.conflit_de));
  const [edition, ouvrirEdition] = createSignal(1);
  const [contenu, montrer] = createSignal(VIDE);
  const [etat, annoncer] = createSignal<EtatRedaction>(
    connue || attendu ? "chargement" : "pret",
  );
  const [suivi, suivre] = createSignal<Suivi>("neuf");
  const [existe, exister] = createSignal(connue);
  const [liens, lier] = createSignal<Liens>({ origine: null, pieces: [] });
  const [expediteur, signer] = createSignal<Expediteur>();
  const d = {
    id,
    base,
    active: true,
    intact: prepare,
    courant: VIDE,
    enregistre: VIDE,
    sort: "neuf" as Suivi,
    copie: crypto.randomUUID(),
    identifiant,
    identifier,
    conflit,
    signalerConflit,
    edition,
    ouvrirEdition,
    contenu,
    etat,
    annoncer,
    suivi,
    existe,
    exister,
    liens,
    lier,
    expediteur,
    signer,
    afficher(c: Contenu) {
      d.courant = c;
      montrer(c);
    },
    /** Contenu de départ : il n’y a encore rien à enregistrer. */
    partir(c: Contenu) {
      d.enregistre = c;
      d.afficher(c);
    },
    publier(s: Suivi) {
      d.sort = s;
      suivre(s);
    },
    aSauver: (): boolean => d.courant !== d.enregistre,
  };
  return d;
}
type DocumentOuvert = ReturnType<typeof documentDe>;
type Sauvegarde = ReturnType<typeof sauvegardeBrouillon>;
type Pieces = ReturnType<typeof creerPieces>;
interface Suite {
  enregistree: (ancienne: string, nouvelle: string) => void;
  fermee: () => void;
}
function adopter(d: DocumentOuvert, lu: Brouillon, pieces: Pieces) {
  const { destinataires, objet, texte, html, identite, format } = lu;
  d.base = lu;
  d.enregistre = { destinataires, objet, texte, html, identite, format };
  d.afficher(d.enregistre);
  d.signer({ adresse: identite, nom: lu.nom_identite });
  d.signalerConflit(Boolean(lu.conflit_de));
  d.lier({ origine: lu.origine, pieces: lu.pieces_reprises });
  pieces.adopter(lu.pieces);
  d.publier(lu.depot);
  d.annoncer("pret");
}

function lectureBrouillon(
  d: DocumentOuvert,
  lire: Api["lire"],
  patienter: (ms: number) => Promise<void>,
  pieces: Pieces,
  disque?: BrouillonsLocaux,
) {
  async function relever() {
    for (let tour = 0; d.sort === "en_attente"; tour++) {
      await patienter(delaiDeReleve(tour));
      if (!d.active) return;
      const lu = await lire(d.id).catch(() => undefined);
      if (lu && lu.version === d.base?.version && d.sort === "en_attente") {
        d.publier(lu.depot);
        d.base = lu;
        void disque?.memoriser(lu);
      }
    }
  }
  function charger(source: () => Promise<Brouillon>) {
    const precedent = d.courant;
    void source().then(
      (lu) => {
        if (!d.active || d.courant !== precedent || d.aSauver()) return;
        if (d.base && d.base.version !== lu.version)
          d.ouvrirEdition((n) => n + 1);
        adopter(d, lu, pieces);
        void disque?.memoriser(lu);
        void relever();
      },
      (erreur) => {
        if (!d.active) return;
        if (d.base) d.annoncer("pret");
        else
          d.annoncer(
            erreur instanceof ApiError && erreur.status === 404
              ? "introuvable"
              : "erreur",
          );
      },
    );
  }
  return { charger, relever };
}

async function noterEchec(
  d: DocumentOuvert,
  erreur: unknown,
  sauvegarde: Sauvegarde,
  s?: Saisie,
  disque?: BrouillonsLocaux,
) {
  if (!d.active) return;
  const refus =
    erreur instanceof ApiError && [404, 409].includes(erreur.status);
  if (disque && s && !(erreur instanceof ApiError && erreur.status < 500)) {
    const gardee = await disque.relire(s.copie);
    if (!d.active) return;
    sauvegarde.reessayer();
    if (s !== sauvegarde.courante()) return;
    if (gardee?.revision === s.revision) {
      d.publier("local");
      return;
    }
  }
  d.publier(refus ? "perime" : "erreur");
}

function ecritureBrouillon(
  d: DocumentOuvert,
  acces: Api,
  sauvegarde: Sauvegarde,
  pieces: Pieces,
  suite: Suite,
  relever: () => Promise<void>,
  disque?: BrouillonsLocaux,
) {
  const autorisee = () => d.active && (!disque || disque.autorise());
  async function envoyer(creation = false) {
    if (
      !autorisee() ||
      (!creation && !d.aSauver()) ||
      (disque && !navigator.onLine)
    )
      return false;
    const s = sauvegarde.courante();
    d.publier(disque ? "synchronisation" : "envoi");
    try {
      const tentative = s
        ? await sauvegarde.preparer(s)
        : {
            id: d.id,
            version: d.base?.version ?? 0,
            contenu: d.courant,
            revision: d.copie,
          };
      if (!autorisee()) return false;
      const recu = await acces.enregistrer(
        tentative.id,
        tentative.version,
        tentative.contenu,
        tentative.revision,
      );
      if (!autorisee()) return false;
      const ancienne = d.id;
      if (recu.conflit_de === ancienne) {
        d.id = recu.id;
        d.identifier(d.id);
        d.signalerConflit(true);
        pieces.arreter();
        pieces.adopter(recu.pieces);
      } else {
        pieces.actualiser(recu.pieces);
      }
      d.copie = crypto.randomUUID();
      d.base = recu;
      d.enregistre = tentative.contenu;
      d.intact = false;
      d.exister(true);
      suite.enregistree(ancienne, d.id);
      await sauvegarde.accepter(s, recu, d.aSauver() ? d.courant : undefined);
      d.publier(d.aSauver() ? "modifie" : recu.depot);
      void relever();
      return true;
    } catch (erreur) {
      await noterEchec(d, erreur, sauvegarde, s, disque);
      return false;
    }
  }
  return envoyer;
}

function envoiDuDocument(
  d: DocumentOuvert,
  pieces: Pieces,
  assurer: () => Promise<unknown>,
  enregistrer: () => Promise<boolean>,
  compte?: number,
  disque?: BrouillonsLocaux,
) {
  return creerEnvoi({
    compte,
    id: () => d.id,
    contenu: () => d.courant,
    piecesPretes: () => pieces.liste().every((p) => p.etat === "complete"),
    async enregistrer() {
      await assurer();
      if (!d.base) return;
      while (d.aSauver() && (await enregistrer())) {
        /* rejoindre la dernière saisie */
      }
      if (d.aSauver()) return;
      d.intact = false;
      return { id: d.id, version: d.base.version };
    },
    classer(version) {
      if (!d.aSauver() && (!d.base || d.base.version === version)) {
        disque?.retirer(d.id);
      }
    },
  });
}

function creerRedaction(
  id: string,
  source: (() => Promise<Brouillon>) | undefined,
  prepare: boolean,
  acces: Api,
  patienter: (ms: number) => Promise<void>,
  suite: Suite,
  disque?: BrouillonsLocaux,
  reprise?: Saisie,
  compte?: number,
  modele?: Modele,
) {
  const base = reprise?.base ?? disque?.lire(id);
  const attendu = Boolean(modele && !source && !reprise && !base);
  const d = documentDe(id, Boolean(source), prepare, base, attendu);
  let file: Promise<unknown> = Promise.resolve();
  function enregistrer() {
    const envoi = file.then(() => envoyer());
    file = envoi;
    return envoi;
  }
  const sauvegarde = sauvegardeBrouillon(disque, reprise, enregistrer, () => {
    if (d.sort === "modifie" || d.sort === "erreur") d.publier("local");
  });
  function assurer() {
    const creation = file.then(() => (d.base ? undefined : envoyer(true)));
    file = creation;
    return creation;
  }
  const pieces = creerPieces(() => d.id, assurer, {
    envoyer: acces.envoyerMorceau,
    retirer: acces.retirerPiece,
    copier: joindreCopie,
    copierKdrive: joindreDepuisKdrive,
  });
  const lecture = lectureBrouillon(d, acces.lire, patienter, pieces, disque);
  const envoyer = ecritureBrouillon(
    d,
    acces,
    sauvegarde,
    pieces,
    suite,
    lecture.relever,
    disque,
  );
  const envoi = envoiDuDocument(
    d,
    pieces,
    assurer,
    enregistrer,
    compte,
    disque,
  );
  if (d.base) adopter(d, d.base, pieces);
  if (reprise) {
    d.afficher(reprise.contenu);
    d.publier("local");
    d.exister(Boolean(d.base));
    d.annoncer("pret");
  } else if (source) lecture.charger(source);
  else if (modele && attendu) {
    // Le nouveau message attend son identité, sa signature et son format. Sans réglages
    // lisibles, il part vide.
    void modele()
      .then((depart) => {
        if (depart) d.partir(depart);
      })
      .catch(() => {})
      .finally(() => d.annoncer("pret"));
  }
  // La rédaction complète montre ce brouillon, même réduite. Le fil la rouvre alors
  // plutôt que d’ouvrir un second éditeur du même texte sous la lettre.
  const [enGrand, afficherEnGrand] = createSignal(false);
  function arreter() {
    d.active = false;
    envoi.arreter();
    sauvegarde.arreter();
    pieces.arreter();
    d.publier("neuf");
  }
  function fermer() {
    envoi.fermer();
    arreter();
    void sauvegarde.annuler();
    if (d.intact) void acces.abandonner(d.id).catch(() => {});
    suite.fermee();
  }
  return {
    get id() {
      return d.identifiant();
    },
    conflit: d.conflit,
    envoi,
    enGrand,
    afficherEnGrand,
    edition: d.edition,
    etat: d.etat,
    adressable: () => d.existe() || (Boolean(disque) && d.suivi() !== "neuf"),
    arreter,
    copieLocale: () => sauvegarde.courante()?.copie,
    contenu: d.contenu,
    /** Identité et nom affiché du brouillon enregistré. */
    expediteur: d.expediteur,
    suivi: d.suivi,
    existe: d.existe,
    liens: d.liens,
    pieces,
    aSauver: d.aSauver,
    enregistrer,
    fermer,
    joindre(fichiers: Iterable<File>) {
      d.intact = false;
      pieces.joindre(fichiers);
    },
    modifier(partiel: Partial<Contenu>) {
      d.afficher({ ...d.courant, ...partiel });
      d.publier("modifie");
      sauvegarde.modifier(d.id, d.courant, d.base);
    },
    recharger() {
      d.annoncer("chargement");
      if (source) lecture.charger(source);
    },
    async conserver() {
      await enregistrer();
      if (!d.aSauver()) {
        fermer();
        return true;
      }
      const s = sauvegarde.courante();
      if (!disque || !s) return false;
      const gardee = await disque.relire(s.copie);
      if (gardee?.revision !== s.revision) return false;
      arreter();
      suite.fermee();
      return true;
    },
    async supprimer() {
      await file;
      await acces.abandonner(d.id);
      d.intact = false;
      disque?.retirer(d.id);
      fermer();
    },
  };
}
export type Redaction = ReturnType<typeof creerRedaction>;

/**
 * Réponses commencées, par lettre et par commande : celles qui attendent sur
 * l’appareil, puis celles que cet onglet tient ouvertes, même jamais enregistrées.
 */
function reponsesEnCours(
  disque: BrouillonsLocaux | undefined,
  ouvertes: Iterable<Redaction>,
) {
  const lettres = new Map<string, Partial<Record<GenreReponse, string>>>();
  function noter(id: string, origine?: Origine | null) {
    if (!origine) return;
    const commandes = lettres.get(origine.message) ?? {};
    commandes[origine.genre] = id;
    lettres.set(origine.message, commandes);
  }
  for (const saisie of disque?.attentes() ?? [])
    noter(saisie.id, saisie.base?.origine);
  for (const r of ouvertes) noter(r.id, r.liens().origine);
  return lettres;
}

async function conserverRedactions(redactions: Iterable<Redaction>) {
  for (const r of redactions) {
    if (r.pieces.liste().some((p) => p.etat === "transfert"))
      return t("fileStillUploading");
    while (r.aSauver()) {
      if (!(await r.enregistrer())) return t("draftWaitsReconnection");
    }
  }
}

/** Une rédaction ouverte a changé depuis son dernier enregistrement en ligne. */
function modifiees(redactions: Iterable<Redaction>) {
  return [...redactions].some((r) => r.aSauver());
}

/** Un texte n’est pas en ligne : rédaction modifiée ou copie restée sur l’appareil. */
function horsLigne(redactions: Iterable<Redaction>, disque?: BrouillonsLocaux) {
  return modifiees(redactions) || Boolean(disque?.attentes().length);
}

/**
 * Enregistre en ligne les rédactions ouvertes, puis les copies qui attendent sur
 * l’appareil. Rend la raison d’un texte resté hors ligne.
 */
async function enregistrerTout(
  redactions: Iterable<Redaction>,
  relever: () => Promise<void> | undefined,
  disque?: BrouillonsLocaux,
) {
  const obstacle = await conserverRedactions(redactions);
  if (obstacle) return obstacle;
  await relever();
  if (disque?.attentes().length) return t("draftWaitsReconnection");
}

/** Sans copie durable sur l’appareil, fermer la page perdrait la saisie ouverte. */
function retenirFermeture(
  ouvertes: Map<string, Redaction>,
  cache?: CacheDisque,
) {
  return (e: BeforeUnloadEvent) => {
    if (cache && !cache.sature()) return;
    if (!modifiees(ouvertes.values())) return;
    e.preventDefault();
    e.returnValue = true;
  };
}

const aucuneReleve = () => undefined;

/** Rédactions ouvertes dans cette session, une seule par brouillon. */
export function creerRedactions(
  acces: Api = api,
  patienter = pause,
  cache?: CacheDisque,
  compte?: number,
  modele?: Modele,
) {
  const disque = cache && brouillonsLocaux(cache);
  const ouvertes = new Map<string, Redaction>();
  // Nouveau message que le serveur ne connaît pas encore.
  let neuve: Redaction | undefined;
  // Relève des copies locales, disponible tant que la boîte est affichée.
  let releverAttentes: () => Promise<void> | undefined = aucuneReleve;
  const liste = ressource(async () => {
    if (!disque) return acces.lister();
    const [serveur] = await Promise.allSettled([
      acces.lister(),
      disque.relever(),
    ]);
    if (serveur.status === "fulfilled") return disque.reunir(serveur.value);
    if (disque.attentes().length) return disque.reunir([]);
    throw serveur.reason;
  });

  function creer(
    cle: string,
    source: (() => Promise<Brouillon>) | undefined,
    prepare: boolean,
    reprise?: Saisie,
    depart?: Modele,
  ) {
    // Enregistré ou fermé, le nouveau message laisse la place au suivant.
    const liberer = () => {
      if (neuve === redaction) neuve = undefined;
    };
    const redaction: Redaction = creerRedaction(
      cle,
      source,
      prepare,
      acces,
      patienter,
      {
        enregistree: (ancienne, nouvelle) => {
          if (ancienne !== nouvelle) {
            ouvertes.delete(ancienne);
            ouvertes.set(nouvelle, redaction);
          }
          liberer();
        },
        fermee: () => {
          ouvertes.delete(redaction.id);
          liberer();
        },
      },
      disque,
      reprise,
      compte,
      depart,
    );
    ouvertes.set(cle, redaction);
    return redaction;
  }

  /** Rend la rédaction du brouillon désigné. Sans identifiant, celle du nouveau message. */
  function ouvrir(id?: string): Redaction {
    const connue = id ? ouvertes.get(id) : neuve;
    if (connue) return connue;
    if (id) return creer(id, () => acces.lire(id), false, disque?.choisir(id));
    neuve = creer(crypto.randomUUID(), undefined, false, undefined, modele);
    return neuve;
  }

  /** Fait préparer la réponse à une lettre, ou son transfert, dans un nouveau brouillon. */
  function repondre(message: string, genre: GenreReponse): Redaction {
    const id = crypto.randomUUID();
    return creer(id, () => acces.preparer(message, genre, id), true);
  }

  // Reprend aussi une copie dont la page de rédaction a été fermée pendant la coupure.
  function activer() {
    let temporaire: Redaction | undefined;
    let releve: Promise<void> | undefined;
    let actif = true;
    const occupee = (cle: string) =>
      [...ouvertes.values()].some((r) => r.copieLocale() === cle);
    async function relever(locaux: BrouillonsLocaux) {
      for (const r of ouvertes.values()) if (r.aSauver()) void r.enregistrer();
      await locaux.relever();
      for (const s of locaux.attentes()) {
        if (occupee(s.copie)) continue;
        const attente = await locaux.relire(s.copie);
        if (!actif) return;
        if (!attente || occupee(s.copie)) continue;
        const r = creerRedaction(
          attente.id,
          undefined,
          false,
          acces,
          patienter,
          {
            enregistree: () => {},
            fermee: () => {},
          },
          locaux,
          attente,
        );
        temporaire = r;
        try {
          // Une tentative incertaine précède la saisie qui lui a succédé.
          while (r.aSauver() && (await r.enregistrer())) {
            /* jusqu’à la dernière saisie */
          }
        } finally {
          r.arreter();
          temporaire = undefined;
        }
      }
    }
    function reprendre() {
      if (disque && navigator.onLine && !releve)
        releve = relever(disque).finally(() => {
          releve = undefined;
        });
      return releve;
    }
    releverAttentes = reprendre;
    const avertir = retenirFermeture(ouvertes, cache);
    window.addEventListener("beforeunload", avertir);
    let intervalle: number | undefined;
    if (disque) {
      reprendre();
      intervalle = window.setInterval(reprendre, 30000);
      window.addEventListener("online", reprendre);
    }
    return () => {
      releverAttentes = aucuneReleve;
      window.removeEventListener("beforeunload", avertir);
      actif = false;
      clearInterval(intervalle);
      window.removeEventListener("online", reprendre);
      for (const r of ouvertes.values()) r.arreter();
      temporaire?.arreter();
    };
  }
  return {
    ouvrir,
    ecrireA(address: string, name: string) {
      return creer(
        crypto.randomUUID(),
        undefined,
        false,
        undefined,
        pourCorrespondant(modele, address, name),
      );
    },
    repondre,
    aEnregistrer: () => horsLigne(ouvertes.values(), disque),
    enregistrerEnLigne: () =>
      enregistrerTout(ouvertes.values(), () => releverAttentes(), disque),
    avantChangement: () => conserverRedactions(ouvertes.values()),
    reponsesLocales: () => reponsesEnCours(disque, ouvertes.values()),
    liste,
    activer,
  };
}
export type Redactions = ReturnType<typeof creerRedactions>;
