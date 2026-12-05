import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n";
import { ApiError } from "./api";
import type { Contenu } from "./brouillons-api";
import { creerEnvoi } from "./envoi";

type Acces = NonNullable<Parameters<typeof creerEnvoi>[1]>;
type Etat = Awaited<ReturnType<Acces["lire"]>>["etat"];
const ID = "0190a1b2-0000-7000-8000-000000000001";
const cle = `pli.envoi.1.${ID}`;
const recu = (etat: Etat) => ({ id: ID, etat });
function banc() {
  const contenu: Contenu = {
    destinataires: {
      to: [],
      cc: [],
      bcc: [{ address: "bob@recette.test", name: null }],
    },
    objet: "Objet",
    texte: "Privé",
    html: "<p>Privé</p>",
  };
  const d = {
    compte: 1,
    id: () => ID,
    contenu: () => contenu,
    piecesPretes: vi.fn(() => true),
    enregistrer: vi
      .fn<Parameters<typeof creerEnvoi>[0]["enregistrer"]>()
      .mockResolvedValue({ id: ID, version: 2 }),
    classer: vi.fn(),
  };
  const acces = {
    poster: vi.fn<Acces["poster"]>().mockResolvedValue(recu("en_attente")),
    lire: vi.fn<Acces["lire"]>().mockResolvedValue(recu("classe")),
  };
  const e = creerEnvoi(d, acces);
  return { contenu, d, acces, e };
}
function tenue<T>() {
  let rendre!: (valeur: T) => void;
  const reponse = new Promise<T>((res) => {
    rendre = res;
  });
  return { reponse, rendre };
}
beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Soumettre le brouillon et retrouver son reçu", () => {
  it("attend le clic et protège tous les champs destinataires et les pièces", async () => {
    const { contenu, d, acces, e } = banc();
    expect(e.etat()).toBe("pret");
    expect(e.verrouille()).toBe(false);
    contenu.destinataires.bcc = [];
    await e.envoyer();
    flush();
    expect(e.erreur()).toBe(t("sendAddresses"));
    for (const champ of ["to", "cc", "bcc"] as const) {
      contenu.destinataires[champ] = [{ address: "incomplet@", name: null }];
      await e.envoyer();
      flush();
      expect(e.erreur()).toBe(t("sendAddresses"));
      contenu.destinataires[champ] = [];
    }
    contenu.destinataires.cc = [{ address: "boite@recette.test", name: null }];
    d.piecesPretes.mockReturnValue(false);
    await e.envoyer();
    flush();
    expect(e.erreur()).toBe(t("sendAttachments"));
    expect(d.enregistrer).not.toHaveBeenCalled();
    expect(acces.poster).not.toHaveBeenCalled();
  });
  it("demande la confirmation d’un objet vide, puis fige la version enregistrée", async () => {
    const { contenu, d, acces, e } = banc();
    contenu.objet = " ";
    await e.envoyer();
    flush();
    expect(e.etat()).toBe("objet");
    e.renoncer();
    flush();
    expect(e.etat()).toBe("pret");
    expect(d.enregistrer).not.toHaveBeenCalled();
    await e.envoyer(true);
    flush();
    const intention = acces.poster.mock.calls[0][0];
    expect(intention).toEqual({
      id: ID,
      version: 2,
      operation: expect.any(String),
      sansObjet: true,
    });
    expect(JSON.parse(sessionStorage.getItem(cle) ?? "null")).toEqual(
      intention,
    );
    expect(e.verrouille()).toBe(true);
    e.fermer();
    expect(sessionStorage.getItem(cle)).toBeTruthy();
  });
  it("montre un échec de sauvegarde et permet de corriger le brouillon", async () => {
    const { d, e, acces } = banc();
    d.enregistrer
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(undefined);
    for (let i = 0; i < 2; i++) {
      await e.envoyer();
      flush();
      expect(e.etat()).toBe("erreur");
      expect(e.erreur()).toBe(t("sendSaveError"));
      expect(e.verrouille()).toBe(false);
    }
    expect(acces.poster).not.toHaveBeenCalled();
    await e.envoyer();
    expect(acces.poster).toHaveBeenCalledTimes(1);
  });
  it("absorbe deux clics et ne classe qu’après confirmation", async () => {
    const { acces, e, d } = banc();
    const attente = tenue<Awaited<ReturnType<Acces["poster"]>>>();
    acces.poster.mockReturnValueOnce(attente.reponse);
    const premier = e.envoyer();
    await e.envoyer();
    flush();
    expect(e.etat()).toBe("preparation");
    expect(d.enregistrer).toHaveBeenCalledTimes(1);
    attente.rendre(recu("en_attente"));
    await premier;
    flush();
    expect(e.etat()).toBe("en_attente");
    expect(acces.poster).toHaveBeenCalledTimes(1);
    const op = acces.poster.mock.calls[0][0].operation;
    acces.lire
      .mockResolvedValueOnce(recu("tentative"))
      .mockResolvedValueOnce(recu("accepte"));
    await vi.advanceTimersByTimeAsync(599);
    expect(acces.lire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    flush();
    expect(e.etat()).toBe("tentative");
    await vi.advanceTimersByTimeAsync(600);
    flush();
    expect(e.etat()).toBe("accepte");
    await vi.advanceTimersByTimeAsync(2499);
    expect(d.classer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    flush();
    expect(e.etat()).toBe("classe");
    expect(acces.lire.mock.calls).toEqual([[op], [op], [op]]);
    expect(d.classer).toHaveBeenCalledExactlyOnceWith(2);
    await e.envoyer();
    await vi.advanceTimersByTimeAsync(10000);
    expect(acces.poster).toHaveBeenCalledTimes(1);
    expect(acces.lire).toHaveBeenCalledTimes(3);
    e.fermer();
    expect(sessionStorage.getItem(cle)).toBeNull();
  });
  it("garde l’acceptation affichée si seule la consultation du classement échoue", async () => {
    const { acces, e, d } = banc();
    acces.poster.mockResolvedValue(recu("accepte"));
    acces.lire.mockRejectedValueOnce(new TypeError("coupure"));
    await e.envoyer();
    await vi.advanceTimersByTimeAsync(2500);
    flush();
    expect(e.etat()).toBe("accepte");
    await vi.advanceTimersByTimeAsync(2500);
    flush();
    expect(e.etat()).toBe("classe");
    expect(d.classer).toHaveBeenCalledExactlyOnceWith(2);
    expect(acces.poster).toHaveBeenCalledTimes(1);
  });
  it.each(["incertain", "refuse"] as const)(
    "interrompt la relève au résultat %s",
    async (etat) => {
      const { acces, d, e } = banc();
      acces.poster.mockResolvedValue(recu(etat));
      await e.envoyer();
      flush();
      expect(e.etat()).toBe(etat);
      expect(e.verrouille()).toBe(etat === "incertain");
      await vi.advanceTimersByTimeAsync(30000);
      expect(acces.lire).not.toHaveBeenCalled();
      expect(d.classer).not.toHaveBeenCalled();
      e.fermer();
      expect(Boolean(sessionStorage.getItem(cle))).toBe(etat === "incertain");
    },
  );
  it.each([400, 499])(
    "libère l’éditeur pour un refus HTTP %s",
    async (statut) => {
      const { acces, e } = banc();
      acces.poster.mockRejectedValueOnce(
        new ApiError(statut, "refus", "Relisez le destinataire."),
      );
      await e.envoyer();
      flush();
      expect(e.erreur()).toBe("Relisez le destinataire.");
      expect(e.etat()).toBe("erreur");
      expect(sessionStorage.getItem(cle)).toBeNull();
      acces.poster.mockRejectedValueOnce(
        new ApiError(422, "objet_vide", "Confirmez."),
      );
      await e.envoyer();
      flush();
      expect(e.etat()).toBe("objet");
    },
  );
  it.each([
    new TypeError("coupure"),
    new ApiError(500, "erreur", "Interruption"),
  ])(
    "après une réponse perdue, relit et répète uniquement l’opération inconnue",
    async (panne) => {
      const { acces, d, e } = banc();
      acces.poster.mockRejectedValueOnce(panne);
      await e.envoyer();
      flush();
      expect(e.etat()).toBe("verification");
      const op = acces.poster.mock.calls[0][0];
      e.arreter();
      const autre = creerEnvoi({ ...d, compte: 2 }, acces);
      autre.reprendre();
      expect(acces.lire).not.toHaveBeenCalled();
      const reprise = creerEnvoi(d, acces);
      const attente = tenue<Awaited<ReturnType<Acces["lire"]>>>();
      acces.lire.mockReturnValueOnce(attente.reponse);
      reprise.reprendre();
      reprise.reprendre();
      const lecture = reprise.verifier();
      expect(acces.lire).toHaveBeenCalledExactlyOnceWith(op.operation);
      attente.rendre(recu("en_attente"));
      await lecture;
      acces.lire.mockRejectedValueOnce(new ApiError(503, "erreur", "Coupure"));
      await reprise.verifier();
      flush();
      expect(reprise.etat()).toBe("verification");
      expect(acces.poster).toHaveBeenCalledTimes(1);
      acces.lire.mockRejectedValueOnce(
        new ApiError(404, "envoi_introuvable", "Absent"),
      );
      await reprise.verifier();
      flush();
      expect(reprise.etat()).toBe("en_attente");
      expect(acces.poster.mock.calls).toEqual([[op], [op]]);
    },
  );
  it("se ferme pendant chacune des trois requêtes sans réveiller l’ancien éditeur", async () => {
    const { d, acces, e } = banc();
    const enregistrement = tenue<{ id: string; version: number }>();
    d.enregistrer.mockReturnValueOnce(enregistrement.reponse);
    const debut = e.envoyer();
    e.arreter();
    enregistrement.rendre({ id: ID, version: 2 });
    await debut;
    expect(acces.poster).not.toHaveBeenCalled();
    for (const refus of [false, true]) {
      const suite = creerEnvoi(d, acces);
      const depot = tenue<Awaited<ReturnType<Acces["poster"]>>>();
      acces.poster.mockImplementationOnce(async () => {
        await depot.reponse;
        if (refus) throw new ApiError(422, "refus", "Refus");
        return recu("classe");
      });
      const poste = suite.envoyer();
      await Promise.resolve();
      await Promise.resolve();
      suite.arreter();
      depot.rendre(recu("classe"));
      await poste;
      flush();
      expect(suite.etat()).toBe("preparation");
      expect(d.classer).not.toHaveBeenCalled();
    }
    const suite = creerEnvoi(d, acces);
    const attente = tenue<boolean>();
    acces.lire.mockImplementationOnce(async () => {
      await attente.reponse;
      throw new ApiError(404, "absent", "Absent");
    });
    suite.reprendre();
    const lecture = suite.verifier();
    suite.arreter();
    attente.rendre(true);
    await lecture;
    expect(acces.poster).toHaveBeenCalledTimes(2);
  });
  it("ignore les reçus corrompus, d’un autre brouillon ou sans version", () => {
    const { d, acces } = banc();
    const i = { id: ID, operation: "op", version: 2, sansObjet: false };
    for (const invalide of [
      "{",
      "null",
      ...[
        { ...i, id: "autre" },
        { ...i, operation: 2 },
        { ...i, version: 1.5 },
        { ...i, sansObjet: "non" },
      ].map((v) => JSON.stringify(v)),
    ]) {
      sessionStorage.setItem(cle, invalide);
      const suite = creerEnvoi(d, acces);
      suite.reprendre();
      expect(suite.verifier()).toBeUndefined();
      expect(suite.etat()).toBe("pret");
    }
    expect(acces.lire).not.toHaveBeenCalled();
  });
  it("utilise les routes de l’API même quand le stockage de l’onglet est désactivé", async () => {
    const { d } = banc();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error();
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error();
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(recu("en_attente")))
      .mockResolvedValueOnce(Response.json(recu("classe")));
    vi.stubGlobal("fetch", fetch);
    const e = creerEnvoi(d);
    e.reprendre();
    await e.envoyer();
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(fetch.mock.calls[0][0]).toBe(`/api/v1/drafts/${ID}/send`);
    expect(body).toEqual({
      operation: expect.any(String),
      version_attendue: 2,
      confirmer_sans_objet: false,
    });
    await e.verifier();
    expect(fetch.mock.calls[1][0]).toBe(`/api/v1/sends/${body.operation}`);
  });
});
