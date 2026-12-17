import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n";
import { ApiError } from "./api";
import type { Contenu } from "./brouillons-api";
import { acceptee, creerEnvoi, recus, releve } from "./envoi";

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
    decider: vi.fn<Acces["decider"]>().mockResolvedValue(recu("accepte")),
    annuler: vi.fn<Acces["annuler"]>().mockResolvedValue(recu("annule")),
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
    await e.envoyer({ sansObjet: true });
    flush();
    const intention = acces.poster.mock.calls[0][0];
    expect(intention).toEqual({
      id: ID,
      version: 2,
      operation: expect.any(String),
      sansObjet: true,
      sortirDeLaPile: false,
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
  it("interrompt la relève au refus et rend le brouillon", async () => {
    const { acces, d, e } = banc();
    acces.poster.mockResolvedValue({
      ...recu("refuse"),
      echec: "definitive",
      destinataires: [{ adresse: "bob@recette.test", code: 250, texte: "ok" }],
    });
    await e.envoyer();
    flush();
    expect(e.etat()).toBe("refuse");
    expect(e.verrouille()).toBe(false);
    expect(e.recu()?.echec).toBe("definitive");
    await vi.advanceTimersByTimeAsync(30000);
    expect(acces.lire).not.toHaveBeenCalled();
    expect(d.classer).not.toHaveBeenCalled();
    e.fermer();
    expect(sessionStorage.getItem(cle)).toBeNull();
  });
  it("relit un envoi à vérifier sans le renvoyer, puis le confirme ou le renvoie sur demande", async () => {
    const { acces, d, e } = banc();
    acces.poster.mockResolvedValue(recu("incertain"));
    await e.confirmer();
    expect(acces.decider).not.toHaveBeenCalled();
    await e.envoyer();
    flush();
    expect(e.etat()).toBe("incertain");
    expect(e.verrouille()).toBe(true);
    const op = acces.poster.mock.calls[0][0].operation;
    acces.lire.mockResolvedValue(recu("incertain"));
    await vi.advanceTimersByTimeAsync(4999);
    expect(acces.lire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(acces.lire).toHaveBeenCalledExactlyOnceWith(op);
    await vi.advanceTimersByTimeAsync(5000);
    expect(acces.lire).toHaveBeenCalledTimes(2);
    expect(acces.poster).toHaveBeenCalledTimes(1);
    e.fermer();
    expect(sessionStorage.getItem(cle)).toBeTruthy();
    acces.decider.mockResolvedValueOnce(recu("en_attente"));
    await e.renvoyer();
    flush();
    expect(acces.decider).toHaveBeenCalledExactlyOnceWith(op, "retry");
    expect(e.etat()).toBe("en_attente");
    // Seul un envoi encore à vérifier accepte une décision.
    await e.confirmer();
    expect(acces.decider).toHaveBeenCalledTimes(1);
    expect(acces.lire).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600);
    expect(acces.lire).toHaveBeenCalledTimes(3);
    flush();
    await e.confirmer();
    flush();
    expect(acces.decider).toHaveBeenLastCalledWith(op, "confirm");
    expect(e.etat()).toBe("accepte");
    expect(d.classer).not.toHaveBeenCalled();
  });
  it("garde l’envoi à vérifier vérifiable quand une décision n’aboutit pas", async () => {
    const { acces, e } = banc();
    acces.poster.mockResolvedValue(recu("incertain"));
    await e.envoyer();
    acces.decider.mockRejectedValueOnce(new TypeError("coupure"));
    await e.renvoyer();
    flush();
    expect(e.etat()).toBe("verification");
    await vi.advanceTimersByTimeAsync(30000);
    expect(acces.lire).not.toHaveBeenCalled();
    const arrete = creerEnvoi(banc().d, acces);
    acces.poster.mockResolvedValue(recu("incertain"));
    await arrete.envoyer();
    const decision = tenue<Awaited<ReturnType<Acces["decider"]>>>();
    acces.decider.mockReturnValueOnce(decision.reponse);
    const attente = arrete.confirmer();
    arrete.arreter();
    decision.rendre(recu("accepte"));
    await attente;
    flush();
    expect(arrete.etat()).toBe("incertain");
    acces.decider.mockRejectedValueOnce(new TypeError("coupure"));
    const autre = creerEnvoi(banc().d, acces);
    await autre.envoyer();
    const refus = autre.renvoyer();
    autre.arreter();
    await refus;
    flush();
    expect(autre.etat()).toBe("incertain");
  });
  it("relit calmement un essai ajourné et garde les réponses du serveur", async () => {
    const { acces, e } = banc();
    const reponses = [{ adresse: "bob@recette.test", code: 250, texte: "ok" }];
    acces.poster.mockResolvedValue({
      ...recu("en_attente"),
      echec: "temporaire",
      prochain_essai: 1_800_000_000,
    });
    await e.envoyer();
    acces.lire.mockResolvedValueOnce({
      ...recu("accepte"),
      destinataires: reponses,
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(acces.lire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    flush();
    expect(e.recu()).toEqual({ ...recu("accepte"), destinataires: reponses });
    acces.lire.mockRejectedValueOnce(new TypeError("coupure"));
    await vi.advanceTimersByTimeAsync(2500);
    flush();
    expect(e.etat()).toBe("accepte");
    expect(e.recu()?.destinataires).toEqual(reponses);
  });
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
  it("demande la sortie de la pile et la garde pour le rejeu de la même demande", async () => {
    const { d } = banc();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(recu("en_attente")))
      .mockResolvedValueOnce(
        Response.json(
          { code: "envoi_introuvable", message: "Introuvable." },
          { status: 404 },
        ),
      )
      .mockResolvedValueOnce(Response.json(recu("en_attente")))
      .mockResolvedValueOnce(
        Response.json(
          { code: "envoi_introuvable", message: "Introuvable." },
          { status: 404 },
        ),
      )
      .mockResolvedValueOnce(Response.json(recu("en_attente")));
    vi.stubGlobal("fetch", fetch);
    const corps = (rang: number) => JSON.parse(fetch.mock.calls[rang][1].body);
    const e = creerEnvoi(d);
    await e.envoyer({ sortirDeLaPile: true });
    expect(corps(0)).toMatchObject({
      confirmer_sans_objet: false,
      sortir_de_la_pile: true,
    });
    e.arreter();
    // Une autre page de l’onglet relit l’intention et rejoue la même demande.
    const reprise = creerEnvoi(d);
    reprise.reprendre();
    await reprise.verifier();
    expect(corps(2)).toEqual(corps(0));
    reprise.arreter();
    // Une intention notée avant cette commande ne sort aucun fil.
    const { sortirDeLaPile: _sortie, ...ancienne } = JSON.parse(
      sessionStorage.getItem(cle) ?? "null",
    );
    sessionStorage.setItem(cle, JSON.stringify(ancienne));
    const vieille = creerEnvoi(d);
    vieille.reprendre();
    await vieille.verifier();
    const { sortir_de_la_pile: _demandee, ...ordinaire } = corps(0);
    expect(corps(4)).toEqual(ordinaire);
    vieille.arreter();
  });
  it("programme l’envoi, puis l’annule et rend le brouillon modifiable", async () => {
    const { acces, e } = banc();
    const programme = { echeance: 1_800_000_000, fuseau: "Europe/Paris" };
    await e.annuler();
    expect(acces.annuler).not.toHaveBeenCalled();
    acces.poster.mockResolvedValue({ ...recu("en_attente"), ...programme });
    await e.envoyer(programme);
    flush();
    expect(acces.poster).toHaveBeenCalledWith(
      expect.objectContaining(programme),
    );
    expect(JSON.parse(sessionStorage.getItem(cle) ?? "null")).toMatchObject(
      programme,
    );
    expect([e.etat(), e.verrouille(), e.recu()?.fuseau]).toEqual([
      "en_attente",
      true,
      "Europe/Paris",
    ]);
    await e.annuler();
    flush();
    expect(acces.annuler).toHaveBeenCalledWith(
      acces.poster.mock.calls[0][0].operation,
    );
    expect([e.etat(), e.verrouille(), e.refusAnnulation()]).toEqual([
      "annule",
      false,
      "",
    ]);
    expect(sessionStorage.getItem(cle)).toBeNull();
    // Un envoi annulé ne se relit plus ; le brouillon repart, immédiatement cette fois.
    await vi.runAllTimersAsync();
    expect(acces.lire).not.toHaveBeenCalled();
    acces.poster.mockResolvedValue(recu("en_attente"));
    await e.envoyer();
    flush();
    expect(acces.poster).toHaveBeenCalledTimes(2);
    expect(acces.poster.mock.calls[1][0]).not.toHaveProperty("echeance");
    expect(e.etat()).toBe("en_attente");
    e.arreter();
  });
  it("montre l’état réel d’un envoi parti avant l’annulation, ou une annulation indisponible", async () => {
    const { acces, e } = banc();
    acces.poster.mockResolvedValue({ ...recu("en_attente"), echeance: 1 });
    acces.annuler.mockRejectedValueOnce(
      new ApiError(409, "annulation_impossible", "Trop tard."),
    );
    acces.lire.mockResolvedValue(recu("accepte"));
    await e.envoyer();
    await e.annuler();
    flush();
    expect([e.etat(), e.refusAnnulation()]).toEqual(["accepte", ""]);
    e.arreter();
    const panne = banc();
    panne.acces.annuler.mockRejectedValueOnce(new TypeError("hors ligne"));
    panne.acces.lire.mockResolvedValue(recu("en_attente"));
    await panne.e.envoyer();
    await panne.e.annuler();
    flush();
    expect([panne.e.etat(), panne.e.refusAnnulation()]).toEqual([
      "en_attente",
      t("cancelUnavailable"),
    ]);
    expect(panne.acces.lire).toHaveBeenCalled();
    // Un nouvel essai efface l’annonce de la panne.
    await panne.e.annuler();
    flush();
    expect([panne.e.etat(), panne.e.refusAnnulation()]).toEqual(["annule", ""]);
    panne.e.arreter();
  });
  it("retrouve annulé l’envoi qu’une autre page a annulé", async () => {
    const { d, acces, e } = banc();
    await e.envoyer();
    e.arreter();
    acces.lire.mockResolvedValue(recu("annule"));
    const reprise = creerEnvoi(d, acces);
    reprise.reprendre();
    await reprise.verifier();
    flush();
    expect([reprise.etat(), reprise.verrouille()]).toEqual(["annule", false]);
    expect(sessionStorage.getItem(cle)).toBeNull();
    reprise.arreter();
  });
  it("programme l’envoi par la route de l’API, sans échéance pour un envoi immédiat", async () => {
    const { d } = banc();
    const fetch = vi
      .fn()
      .mockImplementation(async () => Response.json(recu("en_attente")));
    vi.stubGlobal("fetch", fetch);
    const corps = (rang: number) => JSON.parse(fetch.mock.calls[rang][1].body);
    const e = creerEnvoi(d);
    await e.envoyer({ echeance: 1_800_000_000, fuseau: "America/Montreal" });
    expect(corps(0)).toMatchObject({
      echeance: 1_800_000_000,
      fuseau: "America/Montreal",
    });
    expect(corps(0)).not.toHaveProperty("remonter_le");
    expect(corps(0)).not.toHaveProperty("sortir_de_la_pile");
    e.arreter();
    sessionStorage.clear();
    const immediat = creerEnvoi(d);
    await immediat.envoyer();
    expect(Object.keys(corps(1)).sort()).toEqual([
      "confirmer_sans_objet",
      "operation",
      "version_attendue",
    ]);
    immediat.arreter();
    sessionStorage.clear();
    // Comme chez HEY, un envoi peut faire remonter son fil sans réponse.
    const remontant = creerEnvoi(d);
    await remontant.envoyer({ remonter: 1_800_086_400 });
    expect(corps(2)).toMatchObject({ remonter_le: 1_800_086_400 });
    expect(corps(2)).not.toHaveProperty("echeance");
    remontant.arreter();
  });
  it("envoie l’entité scellée sans la garder, et ne rejoue jamais en clair une lettre scellée", async () => {
    const { d } = banc();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(recu("en_attente")))
      .mockResolvedValueOnce(
        Response.json(
          { code: "envoi_introuvable", message: "Introuvable." },
          { status: 404 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const e = creerEnvoi(d);
    await e.envoyer({ corpsPgp: "ENTITE CHIFFREE" });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      corps_pgp: "ENTITE CHIFFREE",
    });
    // L’onglet retient la demande, pas l’entité.
    const gardee = sessionStorage.getItem(cle) ?? "";
    expect(JSON.parse(gardee)).toMatchObject({ pgp: true });
    expect(gardee).not.toContain("ENTITE");
    e.arreter();
    // Une autre page ne retrouve pas le reçu : elle ne poste pas la lettre en clair.
    const reprise = creerEnvoi(d);
    reprise.reprendre();
    await reprise.verifier();
    flush();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect([reprise.etat(), reprise.erreur()]).toEqual([
      "erreur",
      t("pgpReplayLost"),
    ]);
    expect(sessionStorage.getItem(cle)).toBeNull();
    reprise.arreter();
  });
  it("décide d’un envoi et liste les envois par les routes de l’API", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(recu("accepte")))
      .mockResolvedValueOnce(Response.json(recu("en_attente")))
      .mockResolvedValueOnce(Response.json({ envois: [recu("classe")] }))
      .mockResolvedValueOnce(Response.json(recu("annule")));
    vi.stubGlobal("fetch", fetch);
    expect(await recus.decider(ID, "confirm")).toEqual(recu("accepte"));
    expect(await recus.decider(ID, "retry")).toEqual(recu("en_attente"));
    expect(await recus.lister()).toEqual([recu("classe")]);
    expect(await recus.annuler(ID)).toEqual(recu("annule"));
    expect(
      fetch.mock.calls.map(([url, options]) => [url, options.method]),
    ).toEqual([
      [`/api/v1/sends/${ID}/confirm`, "POST"],
      [`/api/v1/sends/${ID}/retry`, "POST"],
      ["/api/v1/sends", "GET"],
      [`/api/v1/sends/${ID}/cancel`, "POST"],
    ]);
  });
});

describe("Lire la réponse du serveur d’envoi", () => {
  it("reconnaît un destinataire accepté à son code de la famille 2xx", () => {
    expect(
      [250, 251, 354, 450, 550].map((code) =>
        acceptee({ adresse: "bob@recette.test", code, texte: "" }),
      ),
    ).toEqual([true, true, false, false, false]);
  });
  it("relit le reçu tant qu’il peut changer, plus calmement pour un essai ajourné", () => {
    expect(
      (
        [
          "en_attente",
          "tentative",
          "accepte",
          "incertain",
          "classe",
          "refuse",
        ] as const
      ).map((etat) => releve(recu(etat))),
    ).toEqual([600, 600, 2500, 5000, undefined, undefined]);
    expect(releve({ ...recu("en_attente"), prochain_essai: 1 })).toBe(5000);
    expect(releve(recu("annule"))).toBeUndefined();
  });
  it("relit un envoi programmé à son échéance, et au moins chaque minute", () => {
    vi.setSystemTime(1_800_000_000_000);
    const programme = (echeance: number) => ({
      ...recu("en_attente"),
      echeance,
    });
    expect(
      [1_800_000_030, 1_800_007_200, 1_799_999_000, 1_800_000_000].map(
        (echeance) => releve(programme(echeance)),
      ),
    ).toEqual([30_000, 60_000, 600, 600]);
  });
});
