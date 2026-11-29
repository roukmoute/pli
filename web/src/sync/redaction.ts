import { createSignal } from "solid-js";
import { ApiError } from "./api";
import {
  abandonnerBrouillon,
  type Contenu,
  type Depot,
  enregistrerBrouillon,
  lireBrouillon,
  listerBrouillons,
} from "./brouillons-api";
import { delaiDeReleve, pause } from "./operations";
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
};
type Api = typeof api;

const VIDE: Contenu = {
  destinataires: { to: [], cc: [], bcc: [] },
  objet: "",
  texte: "",
  html: "",
};

function creerRedaction(
  id: string,
  connue: boolean,
  acces: Api,
  patienter: (duree: number) => Promise<void>,
  /** Appelé au premier enregistrement accepté, puis à la fermeture. */
  suite: { enregistree: () => void; fermee: () => void },
) {
  // Lecture directe : un signal ne rend la valeur écrite qu’après son vidage.
  let courant = VIDE;
  let enregistre = VIDE;
  let version = 0;
  let sort: Suivi = "neuf";
  const [contenu, montrer] = createSignal(courant);
  const [etat, annoncer] = createSignal<EtatRedaction>(
    connue ? "chargement" : "pret",
  );
  const [suivi, suivre] = createSignal<Suivi>(sort);
  const [existe, exister] = createSignal(connue);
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

  function charger() {
    acces.lire(id).then(
      (lu) => {
        const { destinataires, objet, texte, html } = lu;
        courant = { destinataires, objet, texte, html };
        enregistre = courant;
        version = lu.version;
        montrer(courant);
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
  if (connue) charger();

  async function envoyer() {
    const envoye = courant;
    if (envoye === enregistre) return false;
    publier("envoi");
    try {
      const recu = await acces.enregistrer(id, version, envoye);
      version = recu.version;
      enregistre = envoye;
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
  function fermer() {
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
      const envoi = file.then(envoyer);
      file = envoi;
      return envoi;
    },
    recharger() {
      annoncer("chargement");
      charger();
    },
    /** Supprime le brouillon du serveur, puis ferme la rédaction. */
    async supprimer() {
      await acces.abandonner(id);
      fermer();
    },
    /** Oublie la rédaction : sa saisie non enregistrée est perdue. */
    fermer,
  };
}
export type Redaction = ReturnType<typeof creerRedaction>;

/** Rédactions ouvertes dans cette session, une seule par brouillon. */
export function creerRedactions(acces: Api = api, patienter = pause) {
  const ouvertes = new Map<string, Redaction>();
  // Nouveau message que le serveur ne connaît pas encore.
  let neuve: Redaction | undefined;
  const liste = ressource(() => acces.lister());

  /** Rend la rédaction du brouillon désigné. Sans identifiant, celle du nouveau message. */
  function ouvrir(id?: string): Redaction {
    const connue = id ? ouvertes.get(id) : neuve;
    if (connue) return connue;
    const cle = id || crypto.randomUUID();
    // Enregistré ou fermé, le nouveau message laisse la place au suivant.
    const liberer = () => {
      if (neuve === redaction) neuve = undefined;
    };
    const redaction: Redaction = creerRedaction(
      cle,
      Boolean(id),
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
    if (!id) neuve = redaction;
    return redaction;
  }

  return { ouvrir, liste };
}
export type Redactions = ReturnType<typeof creerRedactions>;
