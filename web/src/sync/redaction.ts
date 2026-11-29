import { createSignal } from "solid-js";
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
import { delaiDeReleve, pause } from "./operations";
import { creerPieces } from "./pieces";
import { ressource } from "./ressource";

/** Ouverture d’un brouillon déjà enregistré. Un nouveau message est prêt d’emblée. */
export type EtatRedaction = "chargement" | "introuvable" | "erreur" | "pret";
/**
 * Sort de ce qui est à l’écran : rien à enregistrer, saisie à enregistrer, envoi au
 * serveur, issue du dépôt dans la messagerie, version refusée ou envoi échoué.
 */
export type Suivi = "neuf" | "modifie" | "envoi" | Depot | "perime" | "erreur";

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

function creerRedaction(
  id: string,
  /** Lit le brouillon enregistré, ou le fait préparer. Absent pour un nouveau message. */
  source: (() => Promise<Brouillon>) | undefined,
  /** Vrai pour un brouillon que le serveur vient de préparer : intact, il ne se garde pas. */
  prepare: boolean,
  acces: Api,
  patienter: (duree: number) => Promise<void>,
  /** Appelé au premier enregistrement accepté, puis à la fermeture. */
  suite: { enregistree: () => void; fermee: () => void },
) {
  const connue = Boolean(source);
  // Lecture directe : un signal ne rend la valeur écrite qu’après son vidage.
  let courant = VIDE;
  let enregistre = VIDE;
  let version = 0;
  let sort: Suivi = "neuf";
  // Vrai tant que personne n’a enregistré ni joint de fichier à un brouillon préparé.
  let intact = prepare;
  const [contenu, montrer] = createSignal(courant);
  const [etat, annoncer] = createSignal<EtatRedaction>(
    connue ? "chargement" : "pret",
  );
  const [suivi, suivre] = createSignal<Suivi>(sort);
  const [existe, exister] = createSignal(connue);
  const [liens, lier] = createSignal<Liens>({ origine: null, pieces: [] });
  function publier(nouveau: Suivi) {
    sort = nouveau;
    suivre(nouveau);
  }

  // Tant que l’écran annonce la synchronisation, relit le brouillon pour en connaître l’issue.
  async function relever() {
    for (let tour = 0; sort === "en_attente"; tour++) {
      await patienter(delaiDeReleve(tour));
      const lu = await acces.lire(id).catch(() => undefined);
      if (lu?.version === version && sort === "en_attente") publier(lu.depot);
    }
  }

  function charger(lire: () => Promise<Brouillon>) {
    lire().then(
      (lu) => {
        const { destinataires, objet, texte, html } = lu;
        courant = { destinataires, objet, texte, html };
        enregistre = courant;
        version = lu.version;
        montrer(courant);
        lier({ origine: lu.origine, pieces: lu.pieces_reprises });
        pieces.adopter(lu.pieces);
        publier(lu.depot);
        annoncer("pret");
        void relever();
      },
      (erreur) =>
        annoncer(
          erreur instanceof ApiError && erreur.status === 404
            ? "introuvable"
            : "erreur",
        ),
    );
  }
  if (source) charger(source);

  // Sans saisie à enregistrer, rien ne part, sauf pour faire exister le brouillon.
  async function envoyer(creation = false) {
    const envoye = courant;
    if (!creation && envoye === enregistre) return false;
    publier("envoi");
    try {
      const recu = await acces.enregistrer(id, version, envoye);
      version = recu.version;
      enregistre = envoye;
      intact = false;
      exister(true);
      suite.enregistree();
      // Une saisie arrivée pendant l’envoi reste à enregistrer.
      publier(courant === envoye ? recu.depot : "modifie");
      void relever();
      return true;
    } catch (erreur) {
      // Refusée : une autre version est en place, ou le brouillon a été supprimé ailleurs.
      const refusee =
        erreur instanceof ApiError && [404, 409].includes(erreur.status);
      publier(refusee ? "perime" : "erreur");
      return false;
    }
  }
  let file: Promise<unknown> = Promise.resolve();
  // Une pièce se rattache à un brouillon que le serveur connaît : s’il n’existe pas
  // encore, il est créé tel qu’il est à l’écran.
  function assurer() {
    const creation = file.then(() => {
      if (!version) return envoyer(true);
    });
    file = creation;
    return creation;
  }
  const pieces = creerPieces(id, assurer, {
    envoyer: acces.envoyerMorceau,
    retirer: acces.retirerPiece,
  });
  function oublier() {
    pieces.arreter();
    publier("neuf");
    suite.fermee();
  }

  return {
    id,
    etat,
    contenu,
    suivi,
    /** Vrai dès que le serveur conserve une version du brouillon. */
    existe,
    /** Lettre d’origine d’une réponse ou d’un transfert, et pièces reprises. */
    liens,
    /** Fichiers joints, avec l’avancement de leur transfert. */
    pieces,
    /** Joint des fichiers au brouillon, créé sur le serveur s’il le faut. */
    joindre(fichiers: Iterable<File>) {
      intact = false;
      pieces.joindre(fichiers);
    },
    modifier(partiel: Partial<Contenu>) {
      courant = { ...courant, ...partiel };
      montrer(courant);
      publier("modifie");
    },
    /** Vrai tant que l’écran porte une saisie que le serveur n’a pas acceptée. */
    aSauver: () => courant !== enregistre,
    /**
     * Enregistre ce qui est à l’écran, après l’envoi en cours s’il y en a un.
     * Rend vrai si le serveur a accepté une nouvelle version.
     */
    enregistrer() {
      const envoi = file.then(() => envoyer());
      file = envoi;
      return envoi;
    },
    recharger() {
      annoncer("chargement");
      if (source) charger(source);
    },
    /** Supprime le brouillon du serveur, puis ferme la rédaction. */
    async supprimer() {
      await acces.abandonner(id);
      oublier();
    },
    /** Oublie la rédaction : sa saisie non enregistrée est perdue. */
    fermer() {
      // Une réponse préparée que personne n’a enregistrée ne laisse pas de brouillon.
      if (intact) void acces.abandonner(id).catch(() => {});
      oublier();
    },
  };
}
export type Redaction = ReturnType<typeof creerRedaction>;

/** Rédactions ouvertes dans cette session, une seule par brouillon. */
export function creerRedactions(acces: Api = api, patienter = pause) {
  const ouvertes = new Map<string, Redaction>();
  // Nouveau message que le serveur ne connaît pas encore.
  let neuve: Redaction | undefined;
  const liste = ressource(() => acces.lister());

  function creer(
    cle: string,
    source?: () => Promise<Brouillon>,
    prepare = false,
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
        enregistree: liberer,
        fermee: () => {
          ouvertes.delete(cle);
          liberer();
        },
      },
    );
    ouvertes.set(cle, redaction);
    return redaction;
  }

  /** Rend la rédaction du brouillon désigné. Sans identifiant, celle du nouveau message. */
  function ouvrir(id?: string): Redaction {
    const connue = id ? ouvertes.get(id) : neuve;
    if (connue) return connue;
    if (id) return creer(id, () => acces.lire(id));
    neuve = creer(crypto.randomUUID());
    return neuve;
  }

  /** Fait préparer la réponse à une lettre, ou son transfert, dans un nouveau brouillon. */
  function repondre(message: string, genre: GenreReponse): Redaction {
    const id = crypto.randomUUID();
    return creer(id, () => acces.preparer(message, genre, id), true);
  }

  return { ouvrir, repondre, liste };
}
export type Redactions = ReturnType<typeof creerRedactions>;
