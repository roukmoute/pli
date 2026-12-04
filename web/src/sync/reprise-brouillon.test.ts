import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "./brouillons-api";
import { brouillonsLocaux, type Saisie } from "./brouillons-locaux";
import { choisirAppareil, confirmerAppareil, effacerAppareil } from "./cache";
import { creerRedactions } from "./redaction";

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
  depot: "depose",
  modifie: 1,
  en_reponse_a: null,
  references: [],
  origine: null,
  pieces_reprises: [],
  pieces: [],
});
const arrets: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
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
      const redactions = creerRedactions(acces, undefined, disque);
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
