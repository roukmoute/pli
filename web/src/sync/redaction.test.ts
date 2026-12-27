import { createRoot, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import type {
  Brouillon,
  Contenu,
  GenreReponse,
  PieceJointe,
} from "./brouillons-api";
import { creerRedactions } from "./redaction";

const A = "0190a1b2-0000-7000-8000-0000000000a1";
const PLAN: Contenu = {
  destinataires: {
    to: [{ address: "zoe@exemple.test", name: "Zoé Müller" }],
    cc: [],
    bcc: [],
  },
  objet: "Plan",
  texte: "Bonjour",
  html: "<p>Bonjour</p>",
};
// Le brouillon lu porte aussi son identité et son format.
const PLAN_LU: Contenu = {
  ...PLAN,
  identite: "alice@recette.test",
  format: "html",
};

function brouillon(
  version: number,
  depot: Brouillon["depot"],
  contenu: Contenu = PLAN,
): Brouillon {
  return {
    ...contenu,
    id: A,
    version,
    identite: "alice@recette.test",
    nom_identite: "",
    format: "html",
    modifie: 100,
    depot,
    en_reponse_a: null,
    references: [],
    origine: null,
    pieces_reprises: [],
    pieces: [],
  };
}

// Faux serveur : chaque appel prend la réponse suivante de sa file.
function banc() {
  const acces = {
    lister: vi.fn(async () => []),
    lire: vi.fn<(id: string) => Promise<Brouillon>>(),
    enregistrer:
      vi.fn<
        (id: string, version: number, contenu: Contenu) => Promise<Brouillon>
      >(),
    abandonner: vi.fn(async (_id: string) => {}),
    preparer:
      vi.fn<
        (message: string, genre: GenreReponse, id: string) => Promise<Brouillon>
      >(),
    envoyerMorceau:
      vi.fn<
        (
          brouillon: string,
          piece: { id: string; nom: string },
          morceau: Blob,
          position: number,
        ) => Promise<PieceJointe>
      >(),
    retirerPiece: vi.fn(async (_brouillon: string, _piece: string) => {}),
  };
  const pauses: number[] = [];
  const attentes: (() => void)[] = [];
  // Chaque relève attend que le test la laisse passer.
  const patienter = (duree: number) => {
    pauses.push(duree);
    return new Promise<void>((reprendre) => attentes.push(reprendre));
  };
  const relever = async () => {
    attentes.shift()?.();
    await tourner();
  };
  let fin!: () => void;
  const redactions = createRoot((dispose) => {
    fin = dispose;
    return creerRedactions(acces, patienter);
  });
  return { acces, pauses, relever, redactions, fin };
}

// Laisse passer les promesses en cours, puis applique les écritures.
async function tourner() {
  for (let tour = 0; tour < 12; tour++) await Promise.resolve();
  flush();
}

describe("creerRedactions", () => {
  it("prépare un mail distinct pour le correspondant, en conservant la signature et lui seul en destinataire", async () => {
    const { acces, redactions, fin } = banc();
    const autre = redactions.ouvrir();
    const adresse = "atelier@recette.test";
    const note = redactions.ecrireA(adresse, "");
    await tourner();
    expect(redactions.ouvrir(note.id)).toBe(note);
    expect(redactions.ouvrir()).toBe(autre);
    expect(note.contenu().destinataires.to).toEqual([
      { address: adresse, name: null },
    ]);
    const personnalise = creerRedactions(
      acces,
      undefined,
      undefined,
      1,
      async () => PLAN_LU,
    );
    const mail = personnalise.ecrireA(adresse, "Léa");
    await tourner();
    expect(mail.contenu()).toEqual({
      ...PLAN_LU,
      destinataires: {
        to: [{ address: adresse, name: "Léa" }],
        cc: [],
        bcc: [],
      },
    });
    note.fermer();
    mail.fermer();
    expect(acces.abandonner).not.toHaveBeenCalled();
    expect(acces.enregistrer).not.toHaveBeenCalled();
    fin();
  });

  it("garde une seule rédaction par brouillon et par nouveau message", () => {
    const { acces, redactions, fin } = banc();
    acces.lire.mockReturnValue(new Promise(() => {}));
    const neuve = redactions.ouvrir();
    expect(neuve.id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(redactions.ouvrir()).toBe(neuve);
    expect(redactions.ouvrir(neuve.id)).toBe(neuve);
    expect([neuve.etat(), neuve.suivi(), neuve.existe()]).toEqual([
      "pret",
      "neuf",
      false,
    ]);
    // Un double-clic sur un brouillon ne le lit qu’une fois.
    const reprise = redactions.ouvrir(A);
    expect(redactions.ouvrir(A)).toBe(reprise);
    expect(reprise.id).toBe(A);
    expect(acces.lire.mock.calls).toEqual([[A]]);
    expect([reprise.etat(), reprise.existe()]).toEqual(["chargement", true]);
    // Reprendre un brouillon ne remplace pas le nouveau message en cours.
    expect(redactions.ouvrir()).toBe(neuve);
    // Fermer le brouillon repris n’abandonne pas le nouveau message.
    reprise.fermer();
    expect(redactions.ouvrir()).toBe(neuve);
    expect(redactions.ouvrir(A)).not.toBe(reprise);
    // Fermé, le nouveau message laisse la place à un autre.
    neuve.fermer();
    expect(acces.abandonner).not.toHaveBeenCalled();
    const suivante = redactions.ouvrir();
    expect(suivante).not.toBe(neuve);
    expect(suivante.id).not.toBe(neuve.id);
    fin();
  });

  it("enregistre la saisie à la version lue, puis relève son dépôt", async () => {
    const { acces, pauses, relever, redactions, fin } = banc();
    const redaction = redactions.ouvrir();
    expect(redaction.aSauver()).toBe(false);
    // Sans saisie, rien ne part.
    expect(await redaction.enregistrer()).toBe(false);
    expect(acces.enregistrer).not.toHaveBeenCalled();

    redaction.modifier({ objet: "Plan" });
    redaction.modifier({ destinataires: PLAN.destinataires });
    redaction.modifier({ texte: "Bonjour", html: "<p>Bonjour</p>" });
    flush();
    expect(redaction.contenu()).toEqual(PLAN);
    expect([redaction.suivi(), redaction.aSauver()]).toEqual(["modifie", true]);

    let accepter!: (recu: Brouillon) => void;
    acces.enregistrer.mockReturnValueOnce(
      new Promise((resolve) => {
        accepter = resolve;
      }),
    );
    // La messagerie tarde, puis une lecture échoue, puis le dépôt est fait.
    acces.lire
      .mockResolvedValueOnce(brouillon(1, "en_attente"))
      .mockRejectedValueOnce(new TypeError("réseau"))
      .mockResolvedValueOnce(brouillon(1, "depose"));
    const envoi = redaction.enregistrer();
    await tourner();
    expect(redaction.suivi()).toBe("envoi");
    expect(
      acces.enregistrer.mock.calls.map((appel) => appel.slice(0, 3)),
    ).toEqual([[redaction.id, 0, PLAN]]);
    expect(redaction.aSauver()).toBe(true);
    accepter(brouillon(1, "en_attente"));
    expect(await envoi).toBe(true);
    expect(redaction.aSauver()).toBe(false);
    flush();
    expect([redaction.suivi(), redaction.existe()]).toEqual([
      "en_attente",
      true,
    ]);
    expect(pauses).toEqual([300]);
    await relever();
    await relever();
    expect(redaction.suivi()).toBe("en_attente");
    await relever();
    expect(redaction.suivi()).toBe("depose");
    expect(pauses).toEqual([300, 600, 1200]);
    expect(acces.lire.mock.calls).toEqual([
      [redaction.id],
      [redaction.id],
      [redaction.id],
    ]);
    // Enregistré, le brouillon se retrouve par son identifiant, et un autre message peut commencer.
    expect(redactions.ouvrir(redaction.id)).toBe(redaction);
    expect(redactions.ouvrir()).not.toBe(redaction);

    // L’enregistrement suivant part de la version acceptée.
    redaction.modifier({ objet: "Plan B" });
    acces.enregistrer.mockResolvedValueOnce(brouillon(2, "sans_dossier"));
    expect(await redaction.enregistrer()).toBe(true);
    flush();
    expect(acces.enregistrer.mock.lastCall?.slice(0, 3)).toEqual([
      redaction.id,
      1,
      { ...PLAN, objet: "Plan B" },
    ]);
    expect(redaction.suivi()).toBe("sans_dossier");
    await relever();
    expect(pauses).toEqual([300, 600, 1200]);
    fin();
  });

  it("garde à enregistrer la saisie arrivée pendant l’envoi", async () => {
    const { acces, pauses, redactions, fin } = banc();
    const redaction = redactions.ouvrir();
    redaction.modifier({ objet: "Plan" });
    let accepter!: (recu: Brouillon) => void;
    acces.enregistrer.mockReturnValueOnce(
      new Promise((resolve) => {
        accepter = resolve;
      }),
    );
    const premier = redaction.enregistrer();
    await tourner();
    redaction.modifier({ objet: "Plan B" });
    // Demandé pendant l’envoi, l’enregistrement suivant attend son tour.
    acces.enregistrer.mockResolvedValueOnce(brouillon(2, "depose"));
    const second = redaction.enregistrer();
    await tourner();
    expect(acces.enregistrer).toHaveBeenCalledTimes(1);
    accepter(brouillon(1, "en_attente"));
    expect(await premier).toBe(true);
    expect(await second).toBe(true);
    flush();
    expect(acces.enregistrer.mock.calls.map(([, version]) => version)).toEqual([
      0, 1,
    ]);
    expect(acces.enregistrer.mock.lastCall?.[2].objet).toBe("Plan B");
    expect([redaction.suivi(), redaction.aSauver()]).toEqual(["depose", false]);
    // Aucune relève n’a suivi la version déjà remplacée.
    expect(pauses).toEqual([]);
    expect(acces.lire).not.toHaveBeenCalled();
    fin();
  });

  it("ne publie pas l’issue d’une version que l’écran ne montre plus", async () => {
    const { acces, pauses, relever, redactions, fin } = banc();
    const redaction = redactions.ouvrir();
    redaction.modifier({ objet: "Plan" });
    acces.enregistrer.mockResolvedValueOnce(brouillon(1, "en_attente"));
    let lire!: (lu: Brouillon) => void;
    acces.lire
      .mockReturnValueOnce(
        new Promise((resolve) => {
          lire = resolve;
        }),
      )
      // Une autre fenêtre a enregistré la version 3 : son dépôt n’est pas celui que l’écran attend.
      .mockResolvedValueOnce(brouillon(3, "depose"))
      .mockResolvedValueOnce(brouillon(2, "refuse"));
    await redaction.enregistrer();
    await relever();
    expect(pauses).toEqual([300]);
    // La saisie reprend pendant la relève : sa réponse ne dit plus rien de l’écran.
    redaction.modifier({ objet: "Plan B" });
    lire(brouillon(1, "depose"));
    await tourner();
    expect(redaction.suivi()).toBe("modifie");
    expect(pauses).toEqual([300]);

    acces.enregistrer.mockResolvedValueOnce(brouillon(2, "en_attente"));
    await redaction.enregistrer();
    await relever();
    expect(redaction.suivi()).toBe("en_attente");
    await relever();
    expect(redaction.suivi()).toBe("refuse");
    expect(pauses).toEqual([300, 300, 600]);
    fin();
  });

  it("signale un envoi échoué ou une version refusée sans perdre la saisie", async () => {
    const { acces, redactions, fin } = banc();
    const redaction = redactions.ouvrir();
    redaction.modifier({ objet: "Plan" });
    for (const [erreur, suivi] of [
      [new TypeError("réseau"), "erreur"],
      [new ApiError(503, "database_unavailable", "Indisponible."), "erreur"],
      [new ApiError(409, "brouillon_perime", "Périmé."), "perime"],
      [new ApiError(404, "brouillon_introuvable", "Introuvable."), "perime"],
    ] as const) {
      acces.enregistrer.mockRejectedValueOnce(erreur);
      expect(await redaction.enregistrer()).toBe(false);
      flush();
      expect([redaction.suivi(), redaction.aSauver()]).toEqual([suivi, true]);
      expect(redaction.contenu().objet).toBe("Plan");
      expect(redaction.existe()).toBe(false);
    }
    // Le nouveau message jamais accepté reste celui de « Écrire ».
    expect(redactions.ouvrir()).toBe(redaction);
    acces.enregistrer.mockResolvedValueOnce(brouillon(1, "depose"));
    expect(await redaction.enregistrer()).toBe(true);
    flush();
    expect(redaction.suivi()).toBe("depose");
    expect(acces.enregistrer).toHaveBeenCalledTimes(5);
    fin();
  });

  it("reprend un brouillon enregistré et suit son dépôt en cours", async () => {
    const { acces, pauses, relever, redactions, fin } = banc();
    acces.lire
      .mockResolvedValueOnce(brouillon(4, "en_attente"))
      .mockResolvedValueOnce(brouillon(4, "depose"));
    const redaction = redactions.ouvrir(A);
    await tourner();
    expect([redaction.etat(), redaction.suivi(), redaction.existe()]).toEqual([
      "pret",
      "en_attente",
      true,
    ]);
    expect(redaction.contenu()).toEqual(PLAN_LU);
    expect(redaction.aSauver()).toBe(false);
    await relever();
    expect(redaction.suivi()).toBe("depose");
    expect(pauses).toEqual([300]);
    // La version lue est celle que le prochain enregistrement remplace.
    redaction.modifier({ objet: "Plan B" });
    acces.enregistrer.mockResolvedValueOnce(brouillon(5, "depose"));
    await redaction.enregistrer();
    expect(acces.enregistrer.mock.lastCall?.slice(0, 2)).toEqual([A, 4]);
    fin();
  });

  it("distingue un brouillon introuvable d’une panne, puis recharge", async () => {
    const { acces, redactions, fin } = banc();
    acces.lire
      .mockRejectedValueOnce(new ApiError(404, "brouillon_introuvable", "x"))
      .mockRejectedValueOnce(new ApiError(503, "database_unavailable", "x"))
      .mockRejectedValueOnce(new TypeError("réseau"))
      .mockResolvedValueOnce(brouillon(2, "depose"));
    const redaction = redactions.ouvrir(A);
    await tourner();
    expect(redaction.etat()).toBe("introuvable");
    for (const etat of ["erreur", "erreur", "pret"]) {
      redaction.recharger();
      flush();
      expect(redaction.etat()).toBe("chargement");
      await tourner();
      expect(redaction.etat()).toBe(etat);
    }
    expect(redaction.contenu().objet).toBe("Plan");
    fin();
  });

  it("supprime le brouillon du serveur puis oublie la rédaction", async () => {
    const { acces, pauses, relever, redactions, fin } = banc();
    acces.lire
      .mockResolvedValueOnce(brouillon(2, "en_attente"))
      .mockResolvedValueOnce(brouillon(2, "depose"));
    const redaction = redactions.ouvrir(A);
    await tourner();
    expect(redaction.suivi()).toBe("en_attente");
    acces.abandonner.mockRejectedValueOnce(new TypeError("réseau"));
    await expect(redaction.supprimer()).rejects.toThrow("réseau");
    // La suppression échouée garde la rédaction ouverte.
    expect(redactions.ouvrir(A)).toBe(redaction);
    await redaction.supprimer();
    expect(acces.abandonner.mock.calls).toEqual([[A], [A]]);
    // Une relève programmée avant la fermeture ne relit pas le brouillon supprimé.
    await relever();
    expect(acces.lire).toHaveBeenCalledTimes(1);
    expect(redaction.suivi()).toBe("neuf");
    expect(pauses).toEqual([300]);
    acces.lire.mockReturnValue(new Promise(() => {}));
    expect(redactions.ouvrir(A)).not.toBe(redaction);
    fin();
  });

  it("fait préparer une réponse et ne garde pas celle que personne n’a écrite", async () => {
    const { acces, redactions, fin } = banc();
    const origine = { message: "1-1-3", fil: "1/jardin", genre: "reply" };
    const pieces = [
      { partie: 2, nom: "plan.pdf", mime: "application/pdf", taille: 3 },
    ];
    const prepare = (id: string): Brouillon => ({
      ...brouillon(1, "depose"),
      id,
      origine: origine as Brouillon["origine"],
      pieces_reprises: pieces,
    });
    acces.preparer
      .mockRejectedValueOnce(new ApiError(503, "messagerie_indisponible", "x"))
      .mockImplementation(async (_message, _genre, id) => prepare(id));
    const reponse = redactions.repondre("1-1-3", "reply");
    expect([reponse.etat(), reponse.existe()]).toEqual(["chargement", true]);
    expect(reponse.liens()).toEqual({ origine: null, pieces: [] });
    await tourner();
    expect(reponse.etat()).toBe("erreur");
    // Le nouvel essai porte le même identifiant : le serveur n’en fera qu’un brouillon.
    reponse.recharger();
    await tourner();
    expect(acces.preparer.mock.calls).toEqual([
      ["1-1-3", "reply", reponse.id],
      ["1-1-3", "reply", reponse.id],
    ]);
    expect([reponse.etat(), reponse.suivi()]).toEqual(["pret", "depose"]);
    expect(reponse.contenu()).toEqual(PLAN_LU);
    expect(reponse.liens()).toEqual({ origine, pieces });
    // Elle se retrouve par son identifiant, sans prendre la place du nouveau message.
    expect(redactions.ouvrir(reponse.id)).toBe(reponse);
    expect(redactions.ouvrir()).not.toBe(reponse);
    expect(acces.lire).not.toHaveBeenCalled();
    // Chaque geste prépare son propre brouillon.
    const seconde = redactions.repondre("1-1-3", "forward");
    expect(seconde).not.toBe(reponse);
    expect(seconde.id).not.toBe(reponse.id);
    expect(acces.preparer.mock.lastCall).toEqual([
      "1-1-3",
      "forward",
      seconde.id,
    ]);
    await tourner();

    // Fermée sans avoir été enregistrée, la réponse préparée est retirée du serveur.
    reponse.fermer();
    expect(acces.abandonner.mock.calls).toEqual([[reponse.id]]);
    acces.lire.mockReturnValue(new Promise(() => {}));
    expect(redactions.ouvrir(reponse.id)).not.toBe(reponse);
    // Une suppression qui échoue ne dérange pas la fermeture.
    acces.abandonner.mockRejectedValueOnce(new TypeError("réseau"));
    seconde.modifier({ objet: "Fwd: Plan" });
    seconde.fermer();
    await tourner();
    expect(acces.abandonner).toHaveBeenCalledTimes(2);
    fin();
  });

  it("compte les réponses ouvertes dans l’onglet, même jamais enregistrées", async () => {
    const { acces, redactions, fin } = banc();
    acces.preparer.mockImplementation(async (message, genre, id) => ({
      ...brouillon(1, "depose"),
      id,
      origine: { message, fil: "1/jardin", genre },
    }));
    const reponse = redactions.repondre("1-1-3", "reply");
    // Tant que la préparation n’a pas répondu, la lettre d’origine reste inconnue.
    expect([...redactions.reponsesLocales()]).toEqual([]);
    await tourner();
    const tous = redactions.repondre("1-1-3", "reply-all");
    await tourner();
    expect([...redactions.reponsesLocales()]).toEqual([
      ["1-1-3", { reply: reponse.id, "reply-all": tous.id }],
    ]);
    expect(reponse.enGrand()).toBe(false);
    // Fermée, la réponse quitte le compte de l’onglet.
    reponse.fermer();
    expect([...redactions.reponsesLocales()]).toEqual([
      ["1-1-3", { "reply-all": tous.id }],
    ]);
    fin();
  });

  it("garde à la fermeture toute rédaction que quelqu’un a enregistrée", async () => {
    const { acces, redactions, fin } = banc();
    // Une réponse enregistrée par son auteur.
    acces.preparer.mockImplementation(async (_message, _genre, id) => ({
      ...brouillon(1, "depose"),
      id,
    }));
    const reponse = redactions.repondre("1-1-3", "reply-all");
    await tourner();
    reponse.modifier({ texte: "Entendu." });
    acces.enregistrer.mockResolvedValueOnce(brouillon(2, "depose"));
    await reponse.enregistrer();
    reponse.fermer();
    // Un brouillon repris à sa première version.
    acces.lire.mockResolvedValueOnce(brouillon(1, "depose"));
    const repris = redactions.ouvrir(A);
    await tourner();
    repris.fermer();
    // Un nouveau message enregistré une fois.
    const neuf = redactions.ouvrir();
    neuf.modifier({ objet: "Plan" });
    acces.enregistrer.mockResolvedValueOnce(brouillon(1, "depose"));
    await neuf.enregistrer();
    neuf.fermer();
    expect(acces.abandonner).not.toHaveBeenCalled();
    // Supprimer une réponse intacte ne la retire qu’une fois.
    const intacte = redactions.repondre("1-1-3", "reply");
    await tourner();
    await intacte.supprimer();
    expect(acces.abandonner.mock.calls).toEqual([[intacte.id]]);
    fin();
  });

  it("fait exister le brouillon avant d’y joindre un fichier", async () => {
    const { acces, redactions, fin } = banc();
    const plan = new File(["plan"], "plan.pdf", { type: "application/pdf" });
    const recue = (taille: number): PieceJointe => ({
      id: "p",
      nom: "plan.pdf",
      type: "application/pdf",
      taille,
      recu: taille,
      etat: "complete",
    });
    acces.envoyerMorceau.mockResolvedValue(recue(4));
    // Un nouveau message est créé tel qu’il est à l’écran, même vide.
    const neuve = redactions.ouvrir();
    acces.enregistrer.mockResolvedValueOnce(brouillon(1, "depose"));
    neuve.joindre([plan]);
    await tourner();
    expect(
      acces.enregistrer.mock.calls.map((appel) => appel.slice(0, 3)),
    ).toEqual([
      [
        neuve.id,
        0,
        {
          destinataires: { to: [], cc: [], bcc: [] },
          objet: "",
          texte: "",
          html: "",
        },
      ],
    ]);
    expect(acces.envoyerMorceau.mock.calls[0].slice(0, 2)).toMatchObject([
      neuve.id,
      { nom: "plan.pdf", taille: 4 },
    ]);
    expect(acces.envoyerMorceau.mock.calls[0][3]).toBe(0);
    expect(neuve.existe()).toBe(true);
    expect(neuve.pieces.liste().map((piece) => piece.etat)).toEqual([
      "complete",
    ]);
    // Il a laissé la place à un autre nouveau message, et une seconde pièce ne le recrée pas.
    expect(redactions.ouvrir()).not.toBe(neuve);
    neuve.joindre([plan]);
    await tourner();
    expect(acces.enregistrer).toHaveBeenCalledTimes(1);
    expect(acces.envoyerMorceau).toHaveBeenCalledTimes(2);
    // Sans saisie depuis, enregistrer n’envoie rien de plus.
    expect(await neuve.enregistrer()).toBe(false);
    expect(acces.enregistrer).toHaveBeenCalledTimes(1);
    // Fermé, le brouillon garde sa pièce : rien n’est abandonné.
    neuve.fermer();
    expect(acces.abandonner).not.toHaveBeenCalled();

    // Un brouillon repris montre ses pièces et n’est pas réenregistré pour en recevoir une.
    acces.lire.mockResolvedValueOnce({
      ...brouillon(2, "depose"),
      pieces: [recue(4), { ...recue(9), id: "q", recu: 2, etat: "en_cours" }],
    });
    const reprise = redactions.ouvrir(A);
    await tourner();
    expect(
      reprise.pieces.liste().map((piece) => [piece.id, piece.etat]),
    ).toEqual([
      ["p", "complete"],
      ["q", "a_rejoindre"],
    ]);
    reprise.joindre([plan]);
    await tourner();
    expect(acces.enregistrer).toHaveBeenCalledTimes(1);
    expect(acces.envoyerMorceau.mock.lastCall?.[0]).toBe(A);
    fin();
  });

  it("garde la réponse préparée à laquelle un fichier a été joint, et arrête ses transferts", async () => {
    const { acces, redactions, fin } = banc();
    acces.preparer.mockImplementation(async (_message, _genre, id) => ({
      ...brouillon(1, "depose"),
      id,
    }));
    const reponse = redactions.repondre("1-1-3", "forward");
    await tourner();
    // Le transfert reste en cours jusqu’à la fermeture.
    const signaux: (AbortSignal | undefined)[] = [];
    acces.envoyerMorceau.mockImplementation(
      (_brouillon, _piece, _morceau, _position, signal?: AbortSignal) => {
        signaux.push(signal);
        return new Promise(() => {});
      },
    );
    reponse.joindre([new File(["plan"], "plan.pdf")]);
    await tourner();
    // Le brouillon préparé existe déjà : il n’est pas recréé.
    expect(acces.enregistrer).not.toHaveBeenCalled();
    expect(signaux.map((signal) => signal?.aborted)).toEqual([false]);
    reponse.fermer();
    expect(signaux.map((signal) => signal?.aborted)).toEqual([true]);
    expect(acces.abandonner).not.toHaveBeenCalled();
    fin();
  });

  it("liste les brouillons du compte", async () => {
    const { acces, redactions, fin } = banc();
    await redactions.liste.charger();
    flush();
    expect(redactions.liste.etat()).toEqual({
      statut: "pret",
      valeur: [],
      perime: false,
    });
    expect(acces.lister).toHaveBeenCalledTimes(1);
    fin();
  });
});

it("attend la pièce d’une réponse préparée et garde le brouillon pendant la remise au relais", async () => {
  const { acces, redactions, fin } = banc();
  acces.preparer.mockImplementation(async (_message, _genre, id) => ({
    ...brouillon(1, "depose"),
    id,
  }));
  const fetch = vi.fn(async () =>
    Response.json({ id: "recu", etat: "en_attente" }),
  );
  vi.stubGlobal("fetch", fetch);
  const r = redactions.repondre("1-1-3", "reply");
  try {
    await tourner();
    const piece: PieceJointe = {
      id: "plan",
      nom: "plan.txt",
      type: "text/plain",
      taille: 2,
      recu: 1,
      etat: "en_cours",
    };
    r.pieces.adopter([piece]);
    flush();
    await r.envoi.envoyer();
    flush();
    expect(r.envoi.etat()).toBe("erreur");
    expect(fetch).not.toHaveBeenCalled();
    r.pieces.adopter([{ ...piece, recu: 2, etat: "complete" }]);
    flush();
    await r.envoi.envoyer();
    flush();
    expect(r.envoi.etat()).toBe("en_attente");
    expect(fetch).toHaveBeenCalledTimes(1);
    r.fermer();
    expect(acces.abandonner).not.toHaveBeenCalled();
  } finally {
    r.arreter();
    fin();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  }
});

it("attend la dernière saisie avant un changement de boîte et laisse reprendre un échec ou un transfert", async () => {
  const { acces, redactions, fin } = banc();
  try {
    const lettre = redactions.ouvrir();
    expect(await redactions.avantChangement()).toBeUndefined();
    lettre.modifier({ objet: "Première saisie" });
    acces.enregistrer.mockRejectedValueOnce(new TypeError("coupure"));
    expect(await redactions.avantChangement()).toContain("brouillon");
    let confirmer!: (b: Brouillon) => void;
    acces.enregistrer
      .mockReturnValueOnce(
        new Promise((resolve) => {
          confirmer = resolve;
        }),
      )
      .mockResolvedValueOnce(brouillon(2, "depose"));
    const depart = redactions.avantChangement();
    await tourner();
    lettre.modifier({ objet: "Dernière saisie" });
    confirmer(brouillon(1, "depose"));
    expect(await depart).toBeUndefined();
    expect(acces.enregistrer.mock.lastCall?.[2].objet).toBe("Dernière saisie");
    acces.envoyerMorceau.mockReturnValue(new Promise(() => {}));
    lettre.joindre([new File(["papier"], "papier.txt")]);
    await tourner();
    expect(await redactions.avantChangement()).toContain("transfert");
  } finally {
    fin();
  }
});

it("enregistre en ligne la saisie d’un appareil partagé et dit quand elle attend la reconnexion", async () => {
  const { acces, redactions, fin } = banc();
  try {
    expect(await redactions.enregistrerEnLigne()).toBeUndefined();
    const lettre = redactions.ouvrir();
    lettre.modifier({ objet: "Saisie partagée" });
    acces.enregistrer.mockRejectedValueOnce(new TypeError("coupure"));
    expect(await redactions.enregistrerEnLigne()).toBe(
      "Votre brouillon attend d’être enregistré. Réessayez après la reconnexion.",
    );
    acces.enregistrer.mockResolvedValueOnce(brouillon(1, "depose"));
    expect(await redactions.enregistrerEnLigne()).toBeUndefined();
    expect(acces.enregistrer.mock.lastCall?.[2].objet).toBe("Saisie partagée");
    expect(lettre.aSauver()).toBe(false);
  } finally {
    fin();
  }
});

it("sur un appareil partagé, signale la saisie hors ligne et retient la fermeture de la page", async () => {
  const { acces, redactions, fin } = banc();
  const quitter = redactions.activer();
  const retenue = () => {
    const fermeture = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(fermeture);
    return fermeture.defaultPrevented;
  };
  try {
    expect(redactions.aEnregistrer()).toBe(false);
    expect(retenue()).toBe(false);
    const lettre = redactions.ouvrir();
    lettre.modifier({ objet: "Pas encore en ligne" });
    expect(redactions.aEnregistrer()).toBe(true);
    expect(retenue()).toBe(true);
    acces.enregistrer.mockResolvedValueOnce(brouillon(1, "depose"));
    expect(await lettre.enregistrer()).toBe(true);
    expect(redactions.aEnregistrer()).toBe(false);
    expect(retenue()).toBe(false);
    lettre.modifier({ objet: "Seconde saisie" });
    expect(retenue()).toBe(true);
    quitter();
    expect(retenue()).toBe(false);
  } finally {
    fin();
  }
});
