import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import * as api from "./brouillons-api";
import { brouillonsLocaux, type Saisie } from "./brouillons-locaux";
import { choisirAppareil, confirmerAppareil, effacerAppareil } from "./cache";
import { creerRedactions } from "./redaction";
import { sauvegardeBrouillon } from "./sauvegarde-brouillon";

const fin = Math.ceil(Date.now() / 1000) + 3600;
const session = {
  address: "banc@recette.test",
  account_id: 2,
  expires_at: fin,
  contexte: `1.2.3.${fin}`,
};
const contenu = (texte: string): api.Contenu => ({
  objet: "Projet",
  texte,
  html: texte,
  destinataires: { to: [], cc: [], bcc: [] },
});
const enregistre = (
  id: string,
  version: number,
  c: api.Contenu,
): api.Brouillon => ({
  ...c,
  id,
  version,
  identite: session.address,
  nom_identite: "",
  format: "html",
  depot: "depose",
  modifie: 1,
  en_reponse_a: null,
  references: [],
  origine: null,
  pieces_reprises: [],
  pieces: [],
});
const arrets: (() => void)[] = [];
const stockage = new IDBFactory();
function differee<T>() {
  let rendre!: (resultat: T) => void;
  let refuser!: (erreur: unknown) => void;
  const promesse = new Promise<T>((resolve, reject) => {
    rendre = resolve;
    refuser = reject;
  });
  return { rendre, refuser, promesse };
}
beforeEach(() => {
  vi.stubGlobal("indexedDB", stockage);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  sessionStorage.clear();
});
afterEach(async () => {
  for (const arreter of arrets.splice(0)) arreter();
  await effacerAppareil();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function banc() {
  const disque = await choisirAppareil(session, true);
  if (!disque) throw Error("Appareil de recette absent");
  const sauver = vi.fn(api.enregistrerBrouillon);
  const lire = vi.fn(api.lireBrouillon);
  const lister = vi.fn(async (): Promise<api.ResumeBrouillon[]> => []);
  const acces = {
    lister,
    lire,
    enregistrer: sauver,
    abandonner: api.abandonnerBrouillon,
    preparer: api.preparerReponse,
    envoyerMorceau: api.envoyerMorceau,
    retirerPiece: api.retirerPiece,
  };
  const ouvrir = () =>
    createRoot((dispose) => {
      arrets.push(dispose);
      const redactions = creerRedactions(
        acces,
        undefined,
        disque,
        session.account_id,
      );
      const quitter = redactions.activer();
      arrets.push(quitter);
      return { redactions, quitter };
    });
  return {
    disque,
    locaux: brouillonsLocaux(disque),
    sauver,
    lire,
    lister,
    ouvrir,
  };
}

it("associe les saisies hors ligne au bouton de leur lettre et de leur action", async () => {
  const { locaux, ouvrir } = await banc();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { redactions } = ouvrir();
  for (const [index, genre] of (
    ["reply", "reply-all", "reply", null] as const
  ).entries()) {
    const id = String(index);
    const base = enregistre(id, 1, contenu("Citation"));
    base.origine = genre && { message: "1-1-4", fil: "1/fil", genre };
    await locaux.sauver({
      id,
      base,
      copie: id,
      revision: id,
      modifie: index,
      contenu: contenu("À samedi"),
    });
  }
  await locaux.sauver({
    id: "nouveau",
    copie: "seule",
    revision: "1",
    modifie: 4,
    contenu: contenu("Nouveau message"),
  });
  expect([...redactions.reponsesLocales()]).toEqual([
    ["1-1-4", { reply: "2", "reply-all": "1" }],
  ]);
});

it("regroupe les frappes, confirme la persistance puis synchronise en arrière-plan", async () => {
  const { disque, locaux, sauver, ouvrir } = await banc();
  const { redactions } = ouvrir();
  const r = redactions.ouvrir();
  sauver.mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  r.modifier(contenu("un"));
  r.modifier(contenu("deux"));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("local");
  });
  expect(sauver).not.toHaveBeenCalled();
  const [s] = locaux.attentes();
  expect((await disque.relireBrouillon<Saisie>(s.copie))?.contenu.texte).toBe(
    "deux",
  );
  await vi.waitFor(
    () => {
      flush();
      expect(r.suivi()).toBe("depose");
    },
    { timeout: 2500 },
  );
  expect(sauver.mock.calls).toEqual([[r.id, 0, contenu("deux"), s.revision]]);
  expect(await locaux.relire(s.copie)).toBeUndefined();
  expect(r.copieLocale()).toBeUndefined();
  expect(locaux.lire(r.id)?.texte).toBe("deux");
});

it("reprend une réponse perdue avant de synchroniser la frappe suivante, même depuis une autre page", async () => {
  const { locaux, sauver, lister, ouvrir } = await banc();
  const ligne = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const premiere = ouvrir();
  const r = premiere.redactions.ouvrir();
  r.modifier(contenu("ancienne"));
  const acceptee = enregistre(r.id, 1, contenu("ancienne"));
  sauver.mockRejectedValueOnce(new TypeError("réponse perdue"));
  expect(await r.enregistrer()).toBe(false);
  const tentative = sauver.mock.calls[0];
  ligne.mockReturnValue(false);
  r.modifier(contenu("dernière"));
  await vi.waitFor(async () => {
    const [s] = locaux.attentes();
    expect((await locaux.relire(s.copie))?.contenu.texte).toBe("dernière");
  });
  premiere.quitter();
  lister.mockRejectedValueOnce(new TypeError("hors ligne"));
  const reprise = ouvrir();
  await reprise.redactions.liste.charger();
  expect(reprise.redactions.liste.valeur()?.[0].extrait).toBe("dernière");
  sauver
    .mockResolvedValueOnce(acceptee)
    .mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  ligne.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(locaux.attentes()).toHaveLength(0));
  expect(sauver.mock.calls[1]).toEqual(tentative);
  expect(sauver.mock.calls[2].slice(0, 3)).toEqual([
    r.id,
    1,
    contenu("dernière"),
  ]);
  expect(locaux.lire(r.id)?.texte).toBe("dernière");
});

it("garde deux saisies isolées quand on duplique un onglet hors ligne", async () => {
  const { locaux, disque, ouvrir } = await banc();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const un = ouvrir().redactions.ouvrir();
  un.modifier(contenu("départ"));
  await vi.waitFor(() => {
    flush();
    expect(un.suivi()).toBe("local");
  });
  const ancienne = locaux.attentes()[0];
  const autre = ouvrir().redactions.ouvrir(un.id);
  autre.modifier(contenu("second"));
  un.modifier(contenu("premier"));
  await vi.waitFor(async () => {
    const copies = locaux.attentes();
    const relues = await Promise.all(copies.map((s) => locaux.relire(s.copie)));
    expect(relues.map((s) => s?.contenu.texte).sort()).toEqual([
      "premier",
      "second",
    ]);
  });
  await locaux.acquitter(ancienne);
  disque.oublierLectures();
  await confirmerAppareil({ ...session, contexte: `1.2.4.${fin}` });
  expect(disque.autorise()).toBe(false);
  expect(await locaux.relire(ancienne.copie)).toBeUndefined();
  const nouveau = await confirmerAppareil({
    ...session,
    contexte: `1.2.4.${fin}`,
  });
  expect(
    nouveau
      ?.toutes<Saisie>("brouillon")
      .map(([, s]) => s.contenu.texte)
      .sort(),
  ).toEqual(["premier", "second"]);
});

it("un brouillon que le serveur refuse de lire ne remplace pas le texte déjà saisi", async () => {
  const { locaux, lire, ouvrir } = await banc();
  const id = crypto.randomUUID();
  const base = enregistre(id, 3, contenu("connu"));
  await locaux.memoriser(base);
  let rendre!: (b: api.Brouillon) => void;
  lire.mockReturnValueOnce(
    new Promise((resolve) => {
      rendre = resolve;
    }),
  );
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const r = ouvrir().redactions.ouvrir(id);
  r.modifier(contenu("actuel"));
  rendre(enregistre(id, 4, contenu("autre")));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("local");
  });
  expect(r.contenu().texte).toBe("actuel");
});

it("verrouille le texte à l’expiration et le rend uniquement au même compte sur un appareil de confiance", async () => {
  const { verrouillerAppareil, reprendreAppareil } = await import("./cache");
  const { disque, locaux, ouvrir } = await banc();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const r = ouvrir().redactions.ouvrir();
  r.modifier(contenu("à reprendre"));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("local");
  });
  disque.ecrire("corps", "lettre", "privé");
  disque.ecrire("operation", "ancienne", {});
  await verrouillerAppareil();
  await verrouillerAppareil();
  expect(disque.autorise()).toBe(false);
  expect(locaux.attentes()).toEqual([]);
  expect(await reprendreAppareil()).toBeUndefined();
  const retour = await choisirAppareil(session, true);
  expect(
    retour?.toutes<Saisie>("brouillon").map(([, s]) => s.contenu.texte),
  ).toEqual(["à reprendre"]);
  expect(retour?.toutes("corps")).toEqual([]);
  expect(retour?.toutes("operation")).toEqual([]);
  await verrouillerAppareil();
  const autre = await choisirAppareil(
    { ...session, account_id: 3, contexte: `1.3.1.${fin}` },
    true,
  );
  expect(autre?.toutes("brouillon")).toEqual([]);
  expect((await choisirAppareil(session, true))?.toutes("brouillon")).toEqual(
    [],
  );
});

it("ferme hors ligne un brouillon conservé sur cet appareil et le synchronise depuis la liste", async () => {
  const { locaux, sauver, ouvrir } = await banc();
  const ligne = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { redactions } = ouvrir();
  const r = redactions.ouvrir();
  r.modifier(contenu("à garder"));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("local");
  });
  expect(await r.conserver()).toBe(true);
  expect(locaux.attentes()).toHaveLength(1);
  sauver.mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  ligne.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(locaux.attentes()).toHaveLength(0));
  expect(locaux.lire(r.id)?.texte).toBe("à garder");
});

it("sur un conflit, rejoue la même copie et distingue les autres refus du serveur", async () => {
  const id = crypto.randomUUID(),
    copie = crypto.randomUUID(),
    c = contenu("autre");
  const fetch = vi.fn<typeof window.fetch>();
  vi.stubGlobal("fetch", fetch);
  const refuser = (status: number, code: string) =>
    Response.json({ code, message: code }, { status });
  for (const erreur of [
    refuser(409, "brouillon_perime"),
    refuser(404, "brouillon_introuvable"),
  ]) {
    const acceptee = { ...enregistre(copie, 1, c), conflit_de: id };
    fetch
      .mockResolvedValueOnce(erreur)
      .mockResolvedValueOnce(Response.json(acceptee));
    expect(await api.enregistrerBrouillon(id, 3, c, copie)).toEqual(acceptee);
    const appel = fetch.mock.calls.at(-1);
    if (!appel) throw Error("Aucune tentative de création");
    const [url, init] = appel;
    expect(url).toBe(`/api/v1/drafts/${copie}`);
    expect(JSON.parse(String(init?.body))).toEqual({
      ...c,
      version_attendue: 0,
      conflit_de: id,
    });
  }
  fetch.mockResolvedValueOnce(refuser(403, "interdit"));
  await expect(api.enregistrerBrouillon(id, 3, c, copie)).rejects.toMatchObject(
    { code: "interdit" },
  );
  fetch.mockRejectedValueOnce(new TypeError("réseau"));
  await expect(api.enregistrerBrouillon(id, 3, c, copie)).rejects.toThrow(
    "réseau",
  );
  expect(fetch.mock.calls).toHaveLength(6);
});

it("retrouve les pièces reçues avant la coupure au prochain enregistrement", async () => {
  const { locaux, lire, sauver, ouvrir } = await banc();
  const id = crypto.randomUUID();
  const connue = enregistre(id, 1, contenu("avant"));
  await locaux.memoriser(connue);
  lire.mockResolvedValue(connue);
  const r = ouvrir().redactions.ouvrir(id);
  const piece: api.PieceJointe = {
    id: crypto.randomUUID(),
    nom: "plan.txt",
    type: "text/plain",
    taille: 50,
    recu: 20,
    etat: "en_cours",
  };
  sauver.mockImplementation(async (id, v, c) => ({
    ...enregistre(id, v + 1, c),
    pieces: [piece],
  }));
  r.modifier(contenu("après"));
  await r.enregistrer();
  flush();
  expect(r.pieces.liste()).toEqual([{ ...piece, etat: "a_rejoindre" }]);
  expect(r.contenu().texte).toBe("après");
});

it("une lecture locale indisponible laisse la rédaction ouverte et permet de retenter l’enregistrement", async () => {
  const { disque, ouvrir, sauver } = await banc();
  const r = ouvrir().redactions.ouvrir();
  const enLigne = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.spyOn(disque, "relireBrouillon").mockRejectedValue(
    new DOMException("Stockage indisponible"),
  );
  r.modifier(contenu("encore ouvert"));
  expect(await r.conserver()).toBe(false);
  enLigne.mockReturnValue(true);
  sauver
    .mockRejectedValueOnce(new TypeError("réseau"))
    .mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  expect(await r.enregistrer()).toBe(false);
  expect(await r.enregistrer()).toBe(true);
  flush();
  expect(r.contenu().texte).toBe("encore ouvert");
  expect(r.suivi()).toBe("depose");
});

it("retrouve la copie de cet onglet, puis la dernière du bon brouillon si ce repère disparaît", async () => {
  const { locaux, disque } = await banc();
  const id = "note",
    autre = "différent";
  const saisie = (id: string, copie: string, modifie: number): Saisie => ({
    id,
    copie,
    revision: crypto.randomUUID(),
    modifie,
    contenu: contenu(copie),
  });
  const a = saisie(id, "premier", 5),
    b = saisie(id, "milieu", 6),
    c = saisie(id, "dernier", 7);
  const exterieur = saisie(autre, "autre brouillon", 8);
  await locaux.sauver(a);
  // Ces écritures proviennent des autres onglets et gardent notre repère intact.
  for (const s of [c, b, exterieur])
    await disque.ecrire("brouillon", s.copie, s);
  expect(locaux.choisir(id)?.copie).toBe("premier");
  sessionStorage.clear();
  expect(locaux.choisir(id)?.copie).toBe("dernier");
  const getItem = Storage.prototype.getItem;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
    this: Storage,
    cle: string,
  ) {
    if (this === sessionStorage) throw new DOMException("Onglet privé");
    return getItem.call(this, cle);
  });
  expect(locaux.choisir(id)?.copie).toBe("dernier");
  expect(locaux.choisir("absent")).toBeUndefined();
});

it("superpose les saisies à la liste serveur et classe les brouillons par dernière modification", async () => {
  const { locaux } = await banc();
  const id = crypto.randomUUID();
  const lue = enregistre(id, 4, contenu("précédente"));
  const courante = {
    id,
    copie: "f",
    revision: "v2",
    modifie: 10,
    base: lue,
    contenu: contenu("locale"),
  };
  const neuve = {
    id: "neuve",
    copie: "n",
    revision: "v1",
    modifie: 20,
    contenu: contenu("fraîche"),
  };
  await locaux.sauver(courante);
  await locaux.sauver(neuve);
  const serveur = [
    { ...lue, extrait: "précédente" },
    { ...lue, id: "ancienne", extrait: "intacte", modifie: 1 },
  ];
  const lignes = locaux.reunir(serveur);
  expect(lignes.map((b) => [b.id, b.version, b.extrait, b.modifie])).toEqual([
    ["neuve", 0, "fraîche", 20],
    [id, 4, "locale", 10],
    ["ancienne", 4, "intacte", 1],
  ]);
});

it("consigne la tentative avant le réseau et remplace uniquement sa propre copie après une nouvelle frappe", async () => {
  const { locaux } = await banc();
  const id = crypto.randomUUID(),
    c = contenu("première");
  const s: Saisie = {
    id,
    copie: "copie initiale",
    revision: "revision initiale",
    contenu: c,
    modifie: 1,
  };
  await locaux.sauver(s);
  const sauvegarde = sauvegardeBrouillon(
    locaux,
    s,
    async () => false,
    () => {},
  );
  arrets.push(sauvegarde.arreter);
  const tentative = await sauvegarde.preparer(s);
  expect((await locaux.relire(s.copie))?.transmission).toEqual(tentative);
  expect(tentative).toEqual({
    id,
    version: 0,
    revision: s.revision,
    contenu: c,
  });
  const instant = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(instant);
  sauvegarde.modifier(id, contenu("suite"));
  await vi.waitFor(async () =>
    expect(await locaux.relire(s.copie)).toBeUndefined(),
  );
  const nouvelle = sauvegarde.courante();
  if (!nouvelle) throw Error("Nouvelle saisie absente");
  expect(nouvelle.modifie).toBe(Math.floor(instant / 1000));
  expect((await locaux.relire(nouvelle.copie))?.transmission).toEqual(
    tentative,
  );
  await sauvegarde.annuler();
  expect(await locaux.relire(nouvelle.copie)).toBeUndefined();
  sauvegarde.modifier(id, contenu("abandonnée immédiatement"));
  await sauvegarde.annuler();
  await Promise.resolve();
  expect(locaux.attentes()).toEqual([]);
});

it("espace les tentatives réseau de une à trente secondes", async () => {
  const { locaux } = await banc();
  vi.useFakeTimers();
  try {
    const envoyer = vi.fn(async () => false);
    const s = sauvegardeBrouillon(locaux, undefined, envoyer, () => {});
    for (const delai of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      envoyer.mockClear();
      s.reessayer();
      await vi.advanceTimersByTimeAsync(delai - 1);
      expect(envoyer).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(envoyer).toHaveBeenCalledTimes(1);
    }
    s.reessayer();
    s.arreter();
    await vi.advanceTimersByTimeAsync(30000);
    expect(envoyer).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("un disque plein après une réponse perdue conserve la dernière saisie jusqu’à son remplacement", async () => {
  const { locaux } = await banc();
  const id = crypto.randomUUID();
  const ancienne = contenu("déjà reçue"),
    derniere = contenu("à conserver");
  const transmission = {
    id,
    version: 0,
    revision: "ancienne",
    contenu: ancienne,
  };
  const s = {
    id,
    copie: "depuis le disque",
    revision: "r2",
    modifie: 10,
    contenu: derniere,
    transmission,
  };
  await locaux.sauver(s);
  const sauvegarde = sauvegardeBrouillon(
    locaux,
    s,
    async () => false,
    () => {},
  );
  arrets.push(sauvegarde.arreter);
  expect(await sauvegarde.preparer(s)).toEqual(transmission);
  const pleine = vi.spyOn(locaux, "sauver").mockResolvedValueOnce(false);
  await sauvegarde.accepter(s, enregistre(id, 1, ancienne), derniere);
  expect((await locaux.relire(s.copie))?.contenu).toEqual(derniere);
  pleine.mockRestore();
  const courante = sauvegarde.courante();
  if (!courante) throw Error("Saisie à transmettre absente");
  const suite = await sauvegarde.preparer(courante);
  expect([suite.version, suite.contenu]).toEqual([1, derniere]);
  expect(await locaux.relire(s.copie)).toBeUndefined();
  expect((await locaux.relire(courante.copie))?.contenu).toEqual(derniere);
  await sauvegarde.accepter(courante, enregistre(id, 2, derniere));
  expect(locaux.attentes()).toHaveLength(0);
});

it("l’onglet resté ouvert reprend la dernière saisie d’un autre onglet déjà fermé", async () => {
  const { disque, locaux, sauver, ouvrir } = await banc();
  const ligne = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const present = ouvrir();
  // Deux instances du cache, comme deux documents utilisant le même IndexedDB.
  vi.resetModules();
  const second = await (await import("./cache")).confirmerAppareil(session);
  if (!second || second === disque)
    throw Error("Le second onglet doit avoir son propre cache mémoire");
  const ecrit = brouillonsLocaux(second);
  const id = crypto.randomUUID(),
    copie = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    c = contenu("onglet fermé");
  await ecrit.sauver({ id, copie, revision, contenu: c, modifie: 10 });
  expect(locaux.attentes()).toEqual([]);
  sauver.mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  ligne.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() =>
    expect(sauver.mock.calls).toEqual([[id, 0, c, revision]]),
  );
  await vi.waitFor(async () =>
    expect(await ecrit.relire(copie)).toBeUndefined(),
  );
  expect(locaux.lire(id)?.texte).toBe(c.texte);
  present.quitter();
});

it("affiche aussitôt la copie puis change d’édition uniquement si le serveur a une nouvelle version", async () => {
  const { locaux, lire, ouvrir } = await banc();
  const id = crypto.randomUUID();
  const premiere = enregistre(id, 1, contenu("sur cet appareil"));
  const seconde = enregistre(id, 2, contenu("d’un autre onglet"));
  await locaux.memoriser(premiere);
  const lecture = differee<api.Brouillon>();
  lire
    .mockReturnValueOnce(lecture.promesse)
    .mockResolvedValueOnce(seconde)
    .mockRejectedValueOnce(new TypeError("coupure"));
  const r = ouvrir().redactions.ouvrir(id);
  flush();
  expect([r.edition(), r.contenu().texte]).toEqual([1, "sur cet appareil"]);
  lecture.rendre(seconde);
  await vi.waitFor(() => {
    flush();
    expect(r.edition()).toBe(2);
  });
  expect(r.contenu().texte).toBe("d’un autre onglet");
  r.recharger();
  await vi.waitFor(() => {
    flush();
    expect(r.etat()).toBe("pret");
  });
  expect(r.edition()).toBe(2);
  r.recharger();
  await vi.waitFor(() => {
    flush();
    expect(r.etat()).toBe("pret");
  });
  expect(r.contenu().texte).toBe("d’un autre onglet");
});

it("une lecture ancienne ne remplace ni une saisie déjà présente ni un enregistrement plus récent", async () => {
  const { locaux, lire, sauver, ouvrir } = await banc();
  const id = crypto.randomUUID();
  const base = enregistre(id, 1, contenu("précédent"));
  await locaux.memoriser(base);
  const premiere = differee<api.Brouillon>(),
    seconde = differee<api.Brouillon>();
  lire
    .mockReturnValueOnce(premiere.promesse)
    .mockReturnValueOnce(seconde.promesse);
  sauver.mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  const r = ouvrir().redactions.ouvrir(id);
  r.modifier(contenu("à conserver"));
  r.recharger();
  seconde.rendre(base);
  await seconde.promesse;
  flush();
  expect(r.contenu().texte).toBe("à conserver");
  expect(await r.enregistrer()).toBe(true);
  premiere.rendre(base);
  await premiere.promesse;
  flush();
  expect(r.contenu().texte).toBe("à conserver");
  expect(locaux.lire(id)?.version).toBe(2);
});

it("identifie et rouvre les deux versions après une modification concurrente", async () => {
  const { locaux, lire, sauver, ouvrir } = await banc();
  const id = crypto.randomUUID(),
    copie = crypto.randomUUID();
  const base = enregistre(id, 1, contenu("original"));
  await locaux.memoriser(base);
  lire.mockResolvedValue(base);
  const { redactions } = ouvrir();
  const r = redactions.ouvrir(id);
  await Promise.resolve();
  r.modifier(contenu("mon texte"));
  sauver.mockResolvedValueOnce({
    ...enregistre(copie, 1, contenu("mon texte")),
    conflit_de: id,
  });
  expect(await r.enregistrer()).toBe(true);
  flush();
  expect(r.id).toBe(copie);
  expect(r.conflit()).toBe(true);
  expect(redactions.ouvrir(copie)).toBe(r);
  const original = redactions.ouvrir(id);
  flush();
  expect(original).not.toBe(r);
  expect(original.conflit()).toBe(false);
  expect(original.contenu().texte).toBe("original");
});

it("distingue une panne temporaire, une saisie locale indisponible et un refus définitif", async () => {
  const { disque, sauver, ouvrir } = await banc();
  const r = ouvrir().redactions.ouvrir();
  flush();
  expect(r.adressable()).toBe(false);
  r.modifier(contenu("projet"));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("local");
  });
  expect(r.adressable()).toBe(true);
  sauver.mockRejectedValueOnce(new ApiError(500, "indisponible", "Panne"));
  expect(await r.enregistrer()).toBe(false);
  flush();
  expect(r.suivi()).toBe("local");
  sauver.mockRejectedValueOnce(new ApiError(403, "refus", "Refusé"));
  expect(await r.enregistrer()).toBe(false);
  flush();
  expect(r.suivi()).toBe("erreur");
  const lecture = vi
    .spyOn(disque, "relireBrouillon")
    .mockResolvedValue(undefined);
  sauver.mockRejectedValueOnce(new TypeError("Réseau"));
  expect(await r.enregistrer()).toBe(false);
  flush();
  expect(r.suivi()).toBe("erreur");
  lecture.mockRestore();
  expect(r.contenu().texte).toBe("projet");
});

it("arrête l’écriture si la session prend fin avant la requête ou pendant sa réponse", async () => {
  const { disque, sauver, ouvrir } = await banc();
  const autorise = vi.spyOn(disque, "autorise");
  const { redactions, quitter } = ouvrir();
  const r = redactions.ouvrir();
  r.modifier(contenu("dernière saisie"));
  autorise.mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect(await r.enregistrer()).toBe(false);
  expect(sauver).not.toHaveBeenCalled();
  const requete = differee<api.Brouillon>();
  sauver.mockReturnValueOnce(requete.promesse);
  const envoi = r.enregistrer();
  await vi.waitFor(() => expect(sauver).toHaveBeenCalledTimes(1));
  quitter();
  requete.rendre(enregistre(r.id, 1, contenu("dernière saisie")));
  expect(await envoi).toBe(false);
  flush();
  expect(r.existe()).toBe(false);
  expect(await r.enregistrer()).toBe(false);
  expect(sauver).toHaveBeenCalledTimes(1);
});

it("une lecture terminée après la fermeture garde le brouillon fermé", async () => {
  const { locaux, lire, ouvrir } = await banc();
  const { redactions } = ouvrir();
  for (const ok of [true, false]) {
    const id = crypto.randomUUID();
    const lecture = differee<api.Brouillon>();
    lire.mockReturnValueOnce(lecture.promesse);
    const r = redactions.ouvrir(id);
    r.fermer();
    if (ok) lecture.rendre(enregistre(id, 1, contenu("ancien")));
    else lecture.refuser(new ApiError(404, "absent", "Introuvable"));
    await lecture.promesse.catch(() => {});
    flush();
    expect(r.suivi()).toBe("neuf");
    expect(r.etat()).toBe("chargement");
    expect(locaux.lire(id)).toBeUndefined();
  }
});

it.each(["fermeture", "ouverture", "acquittement"])(
  "une reprise en arrière-plan tient compte du geste arrivé pendant sa lecture (%s)",
  async (geste) => {
    const { disque, locaux, ouvrir, sauver } = await banc();
    const id = crypto.randomUUID(),
      copie = crypto.randomUUID();
    const s = {
      id,
      copie,
      revision: crypto.randomUUID(),
      contenu: contenu("en attente"),
      modifie: 10,
    };
    await locaux.sauver(s);
    const ecrire = vi.spyOn(disque, "ecrire");
    const lecture = differee<Saisie | undefined>();
    const relire = vi
      .spyOn(disque, "relireBrouillon")
      .mockReturnValueOnce(lecture.promesse);
    const present = ouvrir();
    await vi.waitFor(() => expect(relire).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("online"));
    if (geste === "fermeture") present.quitter();
    if (geste === "ouverture") present.redactions.ouvrir(id);
    if (geste === "acquittement") await locaux.acquitter(s);
    lecture.rendre(geste === "acquittement" ? undefined : s);
    await disque.releverBrouillons();
    expect(sauver).not.toHaveBeenCalled();
    expect(ecrire).not.toHaveBeenCalled();
    expect(relire).toHaveBeenCalledTimes(1);
  },
);

it("l’onglet ouvert garde la main sur sa copie pendant la reconnexion", async () => {
  const { disque, ouvrir, sauver } = await banc();
  const ligne = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const relire = vi.spyOn(disque, "relireBrouillon");
  const r = ouvrir().redactions.ouvrir();
  r.modifier(contenu("en cours"));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("local");
  });
  window.dispatchEvent(new Event("online"));
  await disque.releverBrouillons();
  expect(sauver).not.toHaveBeenCalled();
  const serveur = differee<api.Brouillon>();
  sauver.mockReturnValueOnce(serveur.promesse);
  ligne.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(sauver).toHaveBeenCalledTimes(1));
  await disque.releverBrouillons();
  expect(relire).not.toHaveBeenCalled();
  flush();
  expect(r.suivi()).toBe("synchronisation");
  serveur.rendre(enregistre(r.id, 1, contenu("en cours")));
  await vi.waitFor(() => {
    flush();
    expect(r.suivi()).toBe("depose");
  });
});

it("une fermeture pendant l’enregistrement renonce à conserver la saisie déjà abandonnée", async () => {
  const { sauver, ouvrir } = await banc();
  const serveur = differee<api.Brouillon>();
  sauver.mockReturnValueOnce(serveur.promesse);
  const r = ouvrir().redactions.ouvrir();
  r.modifier(contenu("provisoire"));
  const conservation = r.conserver();
  await vi.waitFor(() => expect(sauver).toHaveBeenCalledTimes(1));
  r.fermer();
  serveur.rendre(enregistre(r.id, 1, contenu("provisoire")));
  expect(await conservation).toBe(false);
});

it("abandonner une saisie retire aussi la copie qu’un disque plein empêchait de remplacer", async () => {
  const { locaux } = await banc();
  const s = {
    id: "id",
    copie: "première",
    revision: "r1",
    modifie: 1,
    contenu: contenu("à abandonner"),
  };
  await locaux.sauver(s);
  const creer = () =>
    sauvegardeBrouillon(
      locaux,
      s,
      async () => false,
      () => {},
    );
  const acquitter = vi.spyOn(locaux, "acquitter");
  const simple = creer();
  await simple.annuler();
  expect(acquitter.mock.calls).toEqual([[s]]);
  await locaux.sauver(s);
  const changee = creer();
  const sauver = vi.spyOn(locaux, "sauver").mockResolvedValue(false);
  changee.modifier(s.id, contenu("dernière frappe"));
  await vi.waitFor(() => expect(sauver).toHaveBeenCalled());
  expect(await locaux.relire(s.copie)).toBeDefined();
  await changee.annuler();
  expect(await locaux.relire(s.copie)).toBeUndefined();
  expect(locaux.attentes()).toEqual([]);
});

it.each([
  { version: 2, modifie: false, retrait: true },
  { version: 3, modifie: false, retrait: false },
  { version: 2, modifie: true, retrait: false },
  { version: 0, modifie: false, retrait: true },
])(
  "ne retire du cache que le brouillon envoyé après rechargement ($version, $modifie)",
  async ({ version, modifie, retrait }) => {
    const id = "0190a1b2-0000-7000-8000-000000000001";
    const operation = "0190a1b2-0000-7000-8000-000000000011";
    const { disque, locaux, lire, ouvrir } = await banc();
    const retirer = vi.spyOn(disque, "retirer");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    lire.mockReturnValue(differee<api.Brouillon>().promesse);
    if (version)
      await locaux.memoriser(
        enregistre(id, version, contenu("Lettre envoyée")),
      );
    const r = ouvrir().redactions.ouvrir(id);
    if (modifie) r.modifier(contenu("Modification de cet onglet"));
    sessionStorage.setItem(
      `pli.envoi.${session.account_id}.${id}`,
      JSON.stringify({ id, operation, version: 2, sansObjet: false }),
    );
    const fetch = vi.fn(async () =>
      Response.json({ id: operation, etat: "classe" }),
    );
    vi.stubGlobal("fetch", fetch);
    r.envoi.reprendre();
    await r.envoi.verifier();
    expect(fetch.mock.calls).toHaveLength(1);
    if (retrait) expect(retirer).toHaveBeenCalledWith("redaction", id);
    else {
      expect(retirer).not.toHaveBeenCalledWith("redaction", id);
      expect(locaux.lire(id)?.version).toBe(version);
    }
  },
);

it("enregistre en ligne les copies restées sur l’appareil et dit quand l’une attend encore", async () => {
  const { locaux, sauver, ouvrir } = await banc();
  const attente =
    "Votre brouillon attend d’être enregistré. Réessayez après la reconnexion.";
  const enLigne = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { redactions, quitter } = ouvrir();
  await locaux.sauver({
    id: "hors-ligne",
    copie: "premiere",
    revision: "r1",
    modifie: 1,
    contenu: contenu("Écrit hors ligne"),
  });
  expect(redactions.aEnregistrer()).toBe(true);
  expect(await redactions.enregistrerEnLigne()).toBe(attente);
  expect(sauver).not.toHaveBeenCalled();
  enLigne.mockReturnValue(true);
  sauver.mockImplementation(async (id, v, c) => enregistre(id, v + 1, c));
  expect(await redactions.enregistrerEnLigne()).toBeUndefined();
  expect(sauver).toHaveBeenCalledWith(
    "hors-ligne",
    0,
    contenu("Écrit hors ligne"),
    "r1",
  );
  expect(locaux.attentes()).toEqual([]);
  expect(redactions.aEnregistrer()).toBe(false);
  // Une fois la boîte quittée, plus aucune relève : la copie reste sur l’appareil.
  quitter();
  await locaux.sauver({
    id: "plus-tard",
    copie: "seconde",
    revision: "r2",
    modifie: 2,
    contenu: contenu("Encore"),
  });
  expect(await redactions.enregistrerEnLigne()).toBe(attente);
  expect(sauver).toHaveBeenCalledTimes(1);
});

/** Rend vrai si la page demande confirmation avant de se fermer. */
function fermetureRetenue() {
  const fermeture = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(fermeture);
  return fermeture.defaultPrevented;
}

it("sur un appareil de confiance, ne retient la fermeture que si la copie locale a échoué", async () => {
  const { disque, locaux, ouvrir } = await banc();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { redactions } = ouvrir();
  const lettre = redactions.ouvrir();
  lettre.modifier(contenu("Gardé sur l’appareil"));
  await vi.waitFor(() => expect(locaux.attentes()).toHaveLength(1));
  expect(fermetureRetenue()).toBe(false);
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("Stockage suspendu", "InvalidStateError");
  });
  lettre.modifier(contenu("Plus de copie durable"));
  await vi.waitFor(() => expect(disque.sature()).toBe(true));
  expect(fermetureRetenue()).toBe(true);
});
