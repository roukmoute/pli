import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import type { Intention } from "./operations";
import {
  aDesMots,
  cheminDesResultats,
  cheminDuResultat,
  cherchable,
  creerRecherche,
  type Demande,
  demandeDesResultats,
  estJour,
  estPerimetre,
  type FiltresRappeles,
  lireFiltres,
  lireRecherche,
  type PageRecherche,
  perimetreDe,
} from "./recherche";
import { lecteurRecherche, reunissable } from "./recherche-reunie";
import { creerLotRecherche } from "./selection-recherche";

const demande: Demande = {
  requete: "facture",
  perimetre: "reception",
  tri: false,
};

const SANS_FILTRE: FiltresRappeles = {
  expediteur: null,
  destinataire: null,
  objet: null,
  texte: null,
  piece: null,
  pieces: false,
  depuis: null,
  avant: null,
};

function page(fils: string[], suite: string | null = null): PageRecherche {
  return {
    compte: 1,
    requete: "facture",
    perimetre: "reception",
    sous_dossiers: false,
    inclure_tri: false,
    filtres: SANS_FILTRE,
    en_ligne: null,
    resultats: fils.map((fil, rang) => ({
      fil,
      message: `1-1-${rang + 1}`,
      objet: `Facture ${fil}`,
      expediteur: { nom: "Noa", adresse: "noa@recette.test" },
      extrait: "",
      date: 100 - rang,
      non_lu: false,
      trouvees: 1,
      dossier: 1,
    })),
    curseur_suivant: suite,
    couverture: { import_en_cours: false, lettres: 3, textes: 3 },
  };
}

function fils(recherche: ReturnType<typeof creerRecherche>) {
  const etat = recherche.etat();
  return etat.statut === "pret"
    ? etat.page.resultats.map((r) => r.fil)
    : etat.statut;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reconnaît les périmètres du serveur et celui de chaque écran", () => {
  for (const valeur of ["reception", "tri", "de_cote", "tout", "dossier/12"])
    expect(estPerimetre(valeur)).toBe(true);
  for (const valeur of [
    "brouillons",
    "dossier/0",
    "dossier/x",
    "dossier/1/2",
    "",
  ])
    expect(estPerimetre(valeur)).toBe(false);
  expect(perimetreDe("/")).toBe("reception");
  expect(perimetreDe("/reception/boite")).toBe("reception");
  expect(perimetreDe("/flux")).toBe("flux");
  expect(perimetreDe("/de-cote")).toBe("de_cote");
  expect(perimetreDe("/dossier/12")).toBe("dossier/12");
  expect(perimetreDe("/brouillons")).toBe("reception");
  expect(perimetreDe("/nouveaux-expediteurs")).toBe("tri");
  expect(perimetreDe("/historique-du-tri")).toBe("tri");
  expect(perimetreDe("/fil/a/message/1-1-1", "justificatifs")).toBe(
    "justificatifs",
  );
  expect(perimetreDe("/fil/a")).toBe("reception");
  expect(perimetreDe("/flux", "justificatifs")).toBe("flux");
  expect(
    perimetreDe("/recherche", undefined, "?requete=x&perimetre=dossier/3"),
  ).toBe("dossier/3");
  expect(perimetreDe("/recherche", undefined, "?perimetre=inconnu")).toBe(
    "reception",
  );
  expect(perimetreDe("/recherche")).toBe("reception");
  expect(perimetreDe("/recherche", undefined, "?perimetre=tout")).toBe("tout");
  expect(perimetreDe("/flux", undefined, "?perimetre=tri")).toBe("flux");
});

it("ne cherche qu’une saisie qui contient une lettre ou un chiffre", () => {
  expect(cherchable("é")).toBe(true);
  expect(cherchable(" 12 ")).toBe(true);
  expect(cherchable(" !? ")).toBe(false);
  expect(cherchable("")).toBe(false);
});

it("décrit la page des résultats par son adresse et chaque résultat par sa lettre", () => {
  const chemin = cheminDesResultats({
    requete: "la facture",
    perimetre: "dossier/3",
    tri: true,
  });
  expect(chemin).toBe(
    "/recherche?requete=la+facture&perimetre=dossier%2F3&tri=1",
  );
  expect(demandeDesResultats(chemin.slice("/recherche".length))).toEqual({
    requete: "la facture",
    perimetre: "dossier/3",
    sousDossiers: false,
    tri: true,
    filtres: {},
    enLigne: false,
  });
  expect(cheminDesResultats(demande)).toBe(
    "/recherche?requete=facture&perimetre=reception",
  );
  expect(
    demandeDesResultats("?requete=%20facture%20&perimetre=flux&tri=0"),
  ).toEqual({
    requete: "facture",
    perimetre: "flux",
    sousDossiers: false,
    tri: false,
    filtres: {},
    enLigne: false,
  });
  for (const adresse of [
    "?requete=!!&perimetre=flux",
    "?requete=a&perimetre=x",
    "?perimetre=flux",
    "?requete=a",
    "",
  ])
    expect(demandeDesResultats(adresse)).toBeUndefined();
  const resultat = page(["fil/1 a"]).resultats[0];
  expect(cheminDuResultat(resultat)).toBe("/fil/fil%2F1%20a/message/1-1-1");
  expect(cheminDuResultat({ ...resultat, tri: "en_attente" })).toBe(
    "/nouveaux-expediteurs",
  );
  expect(cheminDuResultat({ ...resultat, tri: "refuse" })).toBe(
    "/historique-du-tri",
  );
});

it("lit les jours valides et les critères saisis", () => {
  expect(estJour("2026-12-01")).toBe(true);
  for (const jour of ["2026-02-30", "2026-13-01", "2026-12-1", "1/12/2026", ""])
    expect(estJour(jour)).toBe(false);
  const saisis: Record<string, string> = {
    expediteur: " noa ",
    destinataire: "!!",
    objet: "devis",
    texte: "",
    piece: "plan",
    pieces: "1",
    depuis: "2026-12-01",
    jusqua: "2026-02-30",
  };
  expect(lireFiltres((cle) => saisis[cle] ?? null)).toEqual({
    expediteur: "noa",
    objet: "devis",
    piece: "plan",
    pieces: true,
    depuis: "2026-12-01",
  });
  expect(lireFiltres(() => null)).toEqual({});
  expect(lireFiltres((cle) => (cle === "pieces" ? "0" : null))).toEqual({});
  expect(
    lireFiltres((cle) => (cle === "jusqua" ? "2026-12-10" : null)),
  ).toEqual({ jusqua: "2026-12-10" });
});

it("cherche dès qu’un champ porte un mot, même sans saisie libre", () => {
  const vide: Demande = { requete: "", perimetre: "flux", tri: false };
  expect(aDesMots({ ...vide, requete: "facture" })).toBe(true);
  expect(aDesMots(vide)).toBe(false);
  expect(aDesMots({ ...vide, filtres: { destinataire: "lea" } })).toBe(true);
  expect(
    aDesMots({
      ...vide,
      requete: "!!",
      filtres: { objet: "?", pieces: true, depuis: "2026-12-01" },
    }),
  ).toBe(false);
});

it("décrit les critères avancés dans l’adresse de la page des résultats", () => {
  const avancee: Demande = {
    requete: "",
    perimetre: "dossier/3",
    sousDossiers: true,
    tri: false,
    filtres: {
      expediteur: "noa",
      destinataire: "léa",
      objet: "devis",
      texte: "jardin",
      piece: "plan",
      pieces: true,
      depuis: "2026-12-01",
      jusqua: "2026-12-10",
    },
    enLigne: true,
  };
  const chemin = cheminDesResultats(avancee);
  expect(chemin).toBe(
    "/recherche?requete=&perimetre=dossier%2F3&sous_dossiers=1&expediteur=noa" +
      "&destinataire=l%C3%A9a&objet=devis&texte=jardin&piece=plan&pieces=1" +
      "&depuis=2026-12-01&jusqua=2026-12-10&en_ligne=1",
  );
  expect(demandeDesResultats(chemin.slice("/recherche".length))).toEqual(
    avancee,
  );
  // Les sous-dossiers ne valent que pour un dossier ; un champ sans mot ou un jour
  // invalide s’effacent.
  expect(
    demandeDesResultats(
      "?perimetre=tout&sous_dossiers=1&destinataire=lea&expediteur=!!&depuis=2026-02-30",
    ),
  ).toEqual({
    requete: "",
    perimetre: "tout",
    sousDossiers: false,
    tri: false,
    filtres: { destinataire: "lea" },
    enLigne: false,
  });
  expect(
    demandeDesResultats("?requete=a&perimetre=dossier/3&en_ligne=0"),
  ).toMatchObject({ sousDossiers: false, enLigne: false });
  for (const adresse of [
    "?requete=!!&perimetre=flux&objet=devis",
    "?perimetre=flux&pieces=1&depuis=2026-12-01",
    "?requete=&perimetre=flux",
    "?perimetre=inconnu&objet=devis",
  ])
    expect(demandeDesResultats(adresse)).toBeUndefined();
});

it("transmet les critères avancés et refuse une réponse qui ne les rappelle pas", async () => {
  const avancee: Demande = {
    requete: "rapport",
    perimetre: "dossier/3",
    sousDossiers: true,
    tri: false,
    filtres: {
      expediteur: "noa",
      destinataire: "léa",
      objet: "devis",
      texte: "jardin",
      piece: "plan",
      pieces: true,
      depuis: "2026-12-01",
      jusqua: "2026-12-10",
    },
    enLigne: true,
  };
  const depuis = new Date(2026, 11, 1).getTime() / 1000;
  const avant = new Date(2026, 11, 11).getTime() / 1000;
  const rappel: FiltresRappeles = {
    expediteur: "noa",
    destinataire: "léa",
    objet: "devis",
    texte: "jardin",
    piece: "plan",
    pieces: true,
    depuis,
    avant,
  };
  const reponse: PageRecherche = {
    ...page(["a"]),
    requete: "rapport",
    perimetre: "dossier/3",
    sous_dossiers: true,
    filtres: rappel,
    en_ligne: "complete",
  };
  const appels: string[] = [];
  let corps: unknown = reponse;
  vi.stubGlobal("fetch", async (url: string) => {
    appels.push(url);
    return Response.json(corps);
  });
  await expect(lireRecherche(avancee)).resolves.toEqual(reponse);
  expect(appels).toEqual([
    "/api/v1/search?requete=rapport&perimetre=dossier%2F3&sous_dossiers=1" +
      "&expediteur=noa&destinataire=l%C3%A9a&objet=devis&texte=jardin&piece=plan" +
      `&pieces=1&depuis=${depuis}&avant=${avant}&en_ligne=1`,
  ]);
  for (const autre of [
    { ...reponse, sous_dossiers: false },
    { ...reponse, filtres: { ...rappel, objet: "devis signé" } },
    { ...reponse, filtres: { ...rappel, pieces: false } },
    { ...reponse, filtres: { ...rappel, depuis: depuis + 1 } },
    { ...reponse, filtres: { ...rappel, avant: null } },
    { ...reponse, filtres: undefined },
    { ...reponse, en_ligne: null },
  ]) {
    corps = autre;
    await expect(lireRecherche(avancee)).rejects.toThrow(
      "Les résultats reçus ne répondent pas à cette recherche.",
    );
  }
  // Sans recherche en ligne demandée, la réponse n’en annonce aucune.
  corps = { ...page(["a"]), en_ligne: "complete" };
  await expect(lireRecherche(demande)).rejects.toThrow(
    "Les résultats reçus ne répondent pas à cette recherche.",
  );
});

it("demande une page au serveur et refuse une réponse à une autre recherche", async () => {
  const appels: string[] = [];
  let corps: unknown = page(["a"]);
  vi.stubGlobal("fetch", async (url: string) => {
    appels.push(url);
    return Response.json(corps);
  });
  await expect(lireRecherche(demande)).resolves.toEqual(page(["a"]));
  await lireRecherche(
    { requete: "la facture", perimetre: "dossier/3", tri: true, taille: 5 },
    "c0",
  ).catch(() => undefined);
  expect(appels).toEqual([
    "/api/v1/search?requete=facture&perimetre=reception",
    "/api/v1/search?requete=la+facture&perimetre=dossier%2F3&inclure_tri=1&taille=5&curseur=c0",
  ]);
  for (const autre of [
    null,
    { ...page(["a"]), requete: "fact" },
    { ...page(["a"]), perimetre: "flux" },
    { ...page(["a"]), inclure_tri: true },
    { ...page(["a"]), resultats: undefined },
    { ...page(["a"]), couverture: undefined },
    { ...page(["a"]), couverture: { import_en_cours: "non" } },
  ]) {
    corps = autre;
    await expect(lireRecherche(demande)).rejects.toThrow(
      "Les résultats reçus ne répondent pas à cette recherche.",
    );
  }
});

it("ignore la réponse tardive d’une recherche dépassée", async () => {
  const premiere = reponseRetenue<PageRecherche>();
  const seconde = reponseRetenue<PageRecherche>();
  const lire = vi
    .fn<(d: Demande) => Promise<PageRecherche>>()
    .mockReturnValueOnce(premiere.promise)
    .mockReturnValueOnce(seconde.promise);
  const recherche = creerRecherche(lire);
  expect(fils(recherche)).toBe("vide");
  const fact = recherche.chercher({ ...demande, requete: "fact" });
  flush();
  expect(recherche.etat()).toEqual({
    statut: "chargement",
    demande: { ...demande, requete: "fact" },
  });
  const facture = recherche.chercher(demande);
  seconde.resolve(page(["b"]));
  await facture;
  premiere.resolve(page(["a"]));
  await fact;
  flush();
  expect(fils(recherche)).toEqual(["b"]);
  expect(recherche.etat()).toMatchObject({ demande, suite: "attente" });
});

it("ignore l’échec tardif d’une recherche dépassée et signale celui de la courante", async () => {
  let echouer!: (erreur: Error) => void;
  const premiere = new Promise<PageRecherche>((_, rejeter) => {
    echouer = rejeter;
  });
  const lire = vi
    .fn<(d: Demande) => Promise<PageRecherche>>()
    .mockReturnValueOnce(premiere)
    .mockResolvedValueOnce(page(["b"]))
    .mockRejectedValueOnce(new Error("coupure"));
  const recherche = creerRecherche(lire);
  const ancienne = recherche.chercher({ ...demande, requete: "fact" });
  await recherche.chercher(demande);
  echouer(new Error("tard"));
  await ancienne;
  flush();
  expect(fils(recherche)).toEqual(["b"]);
  await recherche.chercher(demande);
  flush();
  expect(recherche.etat()).toEqual({ statut: "erreur", demande });
});

it("ajoute la page suivante, une seule fois, et oublie une suite dépassée", async () => {
  const suiteRetenue = reponseRetenue<PageRecherche>();
  const lire = vi
    .fn<(d: Demande, curseur?: string) => Promise<PageRecherche>>()
    .mockResolvedValueOnce(page(["a", "b"], "c1"))
    .mockRejectedValueOnce(new Error("coupure"))
    .mockResolvedValueOnce(page(["c"]))
    .mockResolvedValueOnce(page(["x"], "c2"))
    .mockReturnValueOnce(suiteRetenue.promise)
    .mockResolvedValueOnce(page(["y"]));
  const recherche = creerRecherche(lire);
  await recherche.suite();
  expect(lire).not.toHaveBeenCalled();
  await recherche.chercher(demande);
  await recherche.suite();
  flush();
  expect(recherche.etat()).toMatchObject({ suite: "echec" });
  expect(fils(recherche)).toEqual(["a", "b"]);
  const encours = recherche.suite();
  flush();
  expect(recherche.etat()).toMatchObject({ suite: "en_cours" });
  // Une suite déjà demandée ne repart pas.
  await recherche.suite();
  await encours;
  flush();
  expect(fils(recherche)).toEqual(["a", "b", "c"]);
  expect(lire).toHaveBeenLastCalledWith(demande, "c1");
  // Sans curseur, il n’y a plus rien à demander.
  await recherche.suite();
  expect(lire).toHaveBeenCalledTimes(3);
  // Une nouvelle recherche rend dépassée la suite de l’ancienne.
  await recherche.chercher(demande);
  const depassee = recherche.suite();
  await recherche.chercher(demande);
  suiteRetenue.resolve(page(["z"]));
  await depassee;
  flush();
  expect(fils(recherche)).toEqual(["y"]);
  recherche.effacer();
  flush();
  expect(recherche.etat()).toEqual({ statut: "vide" });
});

it("efface une recherche encore en route sans laisser sa réponse revenir", async () => {
  const retenue = reponseRetenue<PageRecherche>();
  const recherche = creerRecherche(() => retenue.promise);
  const enRoute = recherche.chercher(demande);
  recherche.effacer();
  retenue.resolve(page(["a"]));
  await enRoute;
  flush();
  expect(recherche.etat()).toEqual({ statut: "vide" });
});

it("transporte la phrase exacte et refuse de chercher les seules exclusions", () => {
  const affine = {
    ...demande,
    requete: "",
    filtres: { sans: "bleu rouge", expression: "de juin", aussi: "dossier" },
  };
  const chemin = cheminDesResultats(affine);
  expect(chemin).toBe(
    "/recherche?requete=&perimetre=reception&aussi=dossier&sans=bleu+rouge&expression=de+juin",
  );
  expect(demandeDesResultats(chemin.slice(10))?.filtres).toEqual(
    affine.filtres,
  );
  expect(aDesMots({ ...affine, filtres: { sans: "bleu" } })).toBe(false);
  expect(aDesMots({ ...affine, filtres: { expression: "de juin" } })).toBe(
    true,
  );
});

it("garde les résultats locaux pendant un complément en ligne et après une panne", async () => {
  const attente = reponseRetenue<PageRecherche>();
  const lire = vi
    .fn()
    .mockResolvedValueOnce(page(["a"], "suite"))
    .mockReturnValueOnce(
      attente.promise.then(() => {
        throw new Error("Panne");
      }),
    );
  const modele = creerRecherche(lire);
  await modele.chercher(demande);
  const reprise = modele.chercher({ ...demande, enLigne: true });
  flush();
  expect(fils(modele)).toEqual(["a"]);
  expect(modele.etat()).toMatchObject({ complement: true });
  await modele.suite();
  expect(lire).toHaveBeenCalledTimes(2);
  attente.resolve(page([]));
  await reprise;
  flush();
  expect(fils(modele)).toEqual(["a"]);
  expect(modele.etat()).toMatchObject({ page: { en_ligne: "indisponible" } });
});

it("ne prête pas les résultats d’une demande à un autre périmètre et ignore une panne tardive", async () => {
  const attente = reponseRetenue<PageRecherche>();
  const lire = vi
    .fn()
    .mockResolvedValueOnce(page(["a"]))
    .mockReturnValueOnce(
      attente.promise.then(() => {
        throw new Error("Panne");
      }),
    )
    .mockResolvedValueOnce(page(["b"]));
  const modele = creerRecherche(lire);
  await modele.chercher(demande);
  const reprise = modele.chercher({
    ...demande,
    perimetre: "flux",
    enLigne: true,
  });
  flush();
  expect(fils(modele)).toBe("chargement");
  await modele.chercher({ ...demande, requete: "jardin" });
  attente.resolve(page([]));
  await reprise;
  flush();
  expect(fils(modele)).toEqual(["b"]);
});

async function selectionner(
  source = page(["a", "b"]),
  options: Partial<Demande> = {},
) {
  const courante = { ...demande, ...options };
  const pages = vi.fn(async () => source);
  const recherche = creerRecherche(pages);
  await recherche.chercher(courante);
  const lire = vi.fn(
    async (): Promise<PageRecherche> => ({
      ...source,
      resultats: [],
      curseur_suivant: null,
      selection: ["a", "b", "c"],
    }),
  );
  const appliquerRecherche = vi.fn(
    async (_operation: Intention): Promise<string[]> => [],
  );
  const compte = { compte: 1, appliquerRecherche };
  const lot = creerLotRecherche(recherche, compte, courante, lire);
  flush();
  return {
    lot,
    choix: lot.selection,
    compte,
    appliquerRecherche,
    pages,
    lire,
    recherche,
    courante,
  };
}

it("compte les fils et vise la conversation entière sans relire les résultats", async () => {
  const source = page(["a", "b"]);
  source.resultats[0].trouvees = 2;
  const { lot, choix, lire, appliquerRecherche, recherche, pages } =
    await selectionner(source);
  expect(lot.nombre()).toBe(0);
  expect(lot.tous()).toBe(false);
  choix.basculer("a", true);
  flush();
  expect(lot.nombre()).toBe(1);
  expect(lot.tous()).toBe(false);
  await choix.marquer(["a"], "lu", false);
  flush();
  expect(appliquerRecherche).toHaveBeenCalledWith({
    type: "non_lu",
    cibles: ["a"],
    vue: "recherche",
  });
  const etat = recherche.etat();
  expect(
    etat.statut === "pret" && etat.page.resultats.map((r) => r.non_lu),
  ).toEqual([true, false]);
  expect(lot.nombre()).toBe(0);
  await lot.tout();
  flush();
  expect(lot.tous()).toBe(true);
  expect(lot.nombre()).toBe(2);
  choix.basculer("b", false);
  flush();
  expect(lot.tous()).toBe(false);
  pages.mockResolvedValueOnce(page(["b"]));
  await choix.partir("corbeille", ["a"]);
  flush();
  expect(appliquerRecherche).toHaveBeenLastCalledWith({
    type: "corbeille",
    cibles: ["a"],
    vue: "recherche",
  });
  expect(fils(recherche)).toEqual(["b"]);
  expect(lire).not.toHaveBeenCalled();
  expect(pages).toHaveBeenCalledTimes(2);
});

it("fige toutes les pages avec les mêmes filtres, puis laisse décocher une exception", async () => {
  const { lot, choix, lire, appliquerRecherche, courante, recherche, pages } =
    await selectionner(page(["a", "b"], "suite"), {
      filtres: { objet: "été" },
    });
  choix.cocher(["a", "b"], true);
  flush();
  expect(lot.tous()).toBe(false);
  await lot.tout();
  flush();
  expect(lire).toHaveBeenCalledWith(courante, undefined, true);
  expect(lot.nombre()).toBe(3);
  expect(lot.tous()).toBe(true);
  choix.basculer("b", false);
  flush();
  expect(lot.tous()).toBe(false);
  expect(lot.nombre()).toBe(2);
  pages.mockResolvedValueOnce(page(["b"]));
  await choix.partir("deplacer", [...choix.choisis()], 42);
  flush();
  expect(lire).toHaveBeenCalledTimes(1);
  expect(appliquerRecherche).toHaveBeenCalledWith({
    type: "deplacer",
    cibles: ["a", "c"],
    destination: 42,
    vue: "recherche",
  });
  expect(fils(recherche)).toEqual(["b"]);
});

it.each([{ perimetre: "tri" as const }, { tri: true }])(
  "la recherche élargie au tri n’envoie jamais une commande de vidage %j",
  async (options) => {
    const { lot, choix, appliquerRecherche, pages } = await selectionner(
      page(["a", "b"]),
      options,
    );
    choix.etendre(["a", "b"], "b", "a");
    flush();
    expect(lot.tous()).toBe(true);
    appliquerRecherche.mockResolvedValueOnce(["a"]);
    await choix.partir("corbeille", ["a", "b"]);
    flush();
    expect(appliquerRecherche).toHaveBeenCalledWith({
      type: "corbeille",
      cibles: ["a", "b"],
      vue: "recherche_tri",
    });
    expect([...choix.choisis()]).toEqual(["a"]);
    expect(lot.nombre()).toBe(1);
    expect(choix.echecs()).toBe(1);
    appliquerRecherche.mockResolvedValueOnce(["a"]);
    await choix.partir("archiver", ["a"]);
    expect(pages).toHaveBeenCalledTimes(2);
  },
);

it.each([
  { compte: 2 },
  { curseur_suivant: "reste" },
  { en_ligne: "indisponible" as const },
  { selection: undefined },
  { selection: ["b"] },
])("refuse une liste incomplète ou périmée %j", async (anomalie) => {
  const { lot, choix, lire, appliquerRecherche } = await selectionner(
    page(["a"], "plus"),
  );
  lire.mockResolvedValueOnce({
    ...page([]),
    selection: ["a"],
    ...anomalie,
  });
  await lot.tout();
  flush();
  expect(lot.erreur()).toBe(true);
  expect(choix.choisis().size).toBe(0);
  expect(lot.travail()).toBeUndefined();
  expect(appliquerRecherche).not.toHaveBeenCalled();
  choix.aucun();
  flush();
  expect(lot.erreur()).toBe(false);
});

it("les piles concernent les fils et seuls les fils reportés quittent la Réception", async () => {
  const { lot, choix, appliquerRecherche, recherche } = await selectionner();
  await lot.tout();
  flush();
  await choix.empiler(["a", "b"], "de_cote");
  flush();
  expect(fils(recherche)).toEqual(["a", "b"]);
  expect(appliquerRecherche).toHaveBeenCalledWith({
    type: "marquer_pile",
    pile: "de_cote",
    vue: "recherche",
    cibles: ["a", "b"],
  });
  appliquerRecherche.mockResolvedValueOnce(["b"]);
  await choix.empiler(["a", "b"], "repondre_plus_tard");
  flush();
  expect(fils(recherche)).toEqual(["b"]);
  expect([...choix.choisis()]).toEqual(["b"]);
});

it("abandonne une sélection encore en vol et interdit les gestes concurrents", async () => {
  const { lot, choix, lire, appliquerRecherche } = await selectionner(
    page(["a"], "plus"),
  );
  const retour = reponseRetenue<PageRecherche>();
  lire.mockReturnValueOnce(retour.promise);
  const enCours = lot.tout();
  flush();
  expect(lot.travail()).toBe("selection");
  expect(lot.disponible()).toBe(false);
  choix.etendre(["a"], "a");
  choix.basculer("a", true);
  await lot.tout();
  flush();
  expect(lire).toHaveBeenCalledTimes(1);
  expect(choix.choisis().size).toBe(0);
  choix.aucun();
  flush();
  expect(lot.disponible()).toBe(true);
  retour.resolve({ ...page([]), selection: ["a"] });
  await enCours;
  flush();
  expect(lot.nombre()).toBe(0);
  expect(appliquerRecherche).not.toHaveBeenCalled();
});

it("abandonne les identifiants en vol quand le compte ou la demande change", async () => {
  const { lot, lire, choix, compte, appliquerRecherche, recherche } =
    await selectionner(page(["a"], "plus"));
  const retour = reponseRetenue<PageRecherche>();
  lire.mockReturnValueOnce(retour.promise);
  const enCours = lot.tout();
  compte.compte = 2;
  retour.resolve({ ...page([]), selection: ["a"] });
  await enCours;
  flush();
  expect(choix.choisis().size).toBe(0);
  expect(lot.disponible()).toBe(false);
  compte.compte = 1;
  await recherche.chercher({ ...demande });
  flush();
  expect(lot.disponible()).toBe(false);
  await choix.partir("archiver", ["a"]);
  expect(appliquerRecherche).not.toHaveBeenCalled();
});

it("ne réactive pas la sélection après avoir quitté les résultats", async () => {
  const { lot, lire } = await selectionner(page(["a"], "suite"));
  const retour = reponseRetenue<PageRecherche>();
  lire.mockReturnValueOnce(retour.promise);
  const enCours = lot.tout();
  lot.quitter();
  retour.resolve({ ...page([]), selection: ["a", "b"] });
  await enCours;
  flush();
  expect(lot.nombre()).toBe(0);
  expect(lot.disponible()).toBe(false);
});

it("ne réécrit pas une autre page à la confirmation d’une action", async () => {
  const { lot, choix, appliquerRecherche, recherche, pages, courante } =
    await selectionner();
  const retour = reponseRetenue<string[]>();
  appliquerRecherche.mockReturnValueOnce(retour.promise);
  const enCours = choix.partir("archiver", ["a"]);
  flush();
  expect(lot.travail()).toBe("action");
  const suivante = { ...courante, requete: "projet" };
  pages.mockResolvedValueOnce(page(["autre"]));
  await recherche.chercher(suivante);
  flush();
  retour.resolve([]);
  await enCours;
  recherche.corriger(courante, () => []);
  flush();
  expect(fils(recherche)).toEqual(["autre"]);
  expect(pages).toHaveBeenCalledTimes(2);
  recherche.effacer();
  recherche.corriger(suivante, () => []);
  flush();
  expect(recherche.etat().statut).toBe("vide");
});

it("garde les coches pendant la pagination sans autoriser une seconde commande", async () => {
  const { lot, choix, pages, recherche } = await selectionner(
    page(["a"], "suite"),
  );
  const retour = reponseRetenue<PageRecherche>();
  pages.mockReturnValueOnce(retour.promise);
  choix.basculer("a", true);
  const enCours = recherche.suite();
  flush();
  expect(lot.disponible()).toBe(false);
  expect(lot.nombre()).toBe(1);
  retour.resolve(page(["b"]));
  await enCours;
  flush();
  expect(lot.disponible()).toBe(true);
  expect(lot.tous()).toBe(false);
  expect(fils(recherche)).toEqual(["a", "b"]);
});

it("efface une erreur dès la nouvelle tentative et désactive une sélection fermée", async () => {
  const { lot, lire } = await selectionner(page(["a"], "suite"));
  expect(lot.erreur()).toBe(false);
  expect(lot.refus()).toBe(false);
  lire.mockRejectedValueOnce(new Error("coupure"));
  await lot.tout();
  flush();
  expect(lot.erreur()).toBe(true);
  await lot.tout();
  flush();
  expect(lot.erreur()).toBe(false);
  expect(lot.tous()).toBe(true);
  lot.quitter();
  expect(lot.disponible()).toBe(false);
});

it("une recherche sans ligne ou sans page ne vaut jamais sélection totale", async () => {
  const { lot, choix, recherche } = await selectionner(page([]));
  expect(lot.tous()).toBe(false);
  recherche.effacer();
  choix.cocher(["ancien"], true);
  flush();
  expect(lot.tous()).toBe(false);
});

const reunie = { ...demande, reunie: true, taille: 2 };
const boites = [
  { id: 1, adresse: "alice@recette.test" },
  { id: 2, adresse: "bob@recette.test" },
];

function chercherEnsemble(
  repondre: (
    compte: number,
    suite: string | null,
    selection: boolean,
  ) => PageRecherche,
) {
  const appels = vi.fn(repondre);
  vi.stubGlobal("fetch", async (chemin: string, init: RequestInit) => {
    if (chemin === "/api/v1/accounts") return Response.json({ boites });
    const p = new URL(chemin, "http://pli.test").searchParams;
    const id = Number(new Headers(init.headers).get("X-Pli-Compte"));
    return Response.json(
      appels(id, p.get("curseur"), p.get("selection") === "1"),
    );
  });
  const recherche = creerRecherche(lecteurRecherche(1));
  const lot = creerLotRecherche(
    recherche,
    { compte: 1, appliquerRecherche: vi.fn() },
    reunie,
  );
  return { recherche, lot, appels };
}

it("réunit les listes communes et tous les dossiers, en gardant les dossiers individuels dans leur boîte", () => {
  for (const nom of [
    "reception",
    "flux",
    "justificatifs",
    "de_cote",
    "repondre_plus_tard",
    "tout",
  ] as const)
    expect(reunissable(nom)).toBe(true);
  for (const nom of ["favoris", "tri", "dossier/1"] as const)
    expect(reunissable(nom)).toBe(false);
});

it("fusionne les dates, les comptes et leurs curseurs sans perdre un homonyme ou relire une boîte épuisée", async () => {
  const { recherche, lot, appels } = chercherEnsemble(
    (compte, suite, selection) => {
      const ids = compte === 1 ? ["a", "meme", "c", "d", "e"] : ["meme", "b"];
      if (selection) return { ...page([]), compte, selection: ids };
      const index = Number(suite);
      const reponse = page(
        ids.slice(index, index + 2),
        ids.length > index + 2 ? String(index + 2) : null,
      );
      for (const [i, r] of reponse.resultats.entries())
        r.date = 100 - index - i - (compte === 2 ? 2 : 0);
      return {
        ...reponse,
        compte,
        couverture: {
          lettres: ids.length,
          textes: compte,
          import_en_cours: compte === 2,
        },
      };
    },
  );
  await recherche.chercher(reunie);
  flush();
  expect(fils(recherche)).toEqual(["1:a", "1:meme"]);
  expect(recherche.etat()).toMatchObject({
    page: {
      compte: 1,
      couverture: { lettres: 7, textes: 3, import_en_cours: true },
    },
  });
  await recherche.suite();
  flush();
  expect(fils(recherche)).toEqual(["1:a", "1:meme", "1:c", "2:meme"]);
  await lot.tout();
  flush();
  expect(lot.selection.choisis()).toEqual(
    new Set(["1:a", "1:meme", "1:c", "1:d", "1:e", "2:meme", "2:b"]),
  );
  expect(lot.tous()).toBe(true);
  await recherche.suite();
  flush();
  expect(fils(recherche)).toEqual([
    "1:a",
    "1:meme",
    "1:c",
    "2:meme",
    "1:d",
    "2:b",
  ]);
  await recherche.suite();
  flush();
  expect(fils(recherche)).toEqual([
    "1:a",
    "1:meme",
    "1:c",
    "2:meme",
    "1:d",
    "2:b",
    "1:e",
  ]);
  expect(recherche.etat()).toMatchObject({ page: { curseur_suivant: null } });
  expect(appels.mock.calls).toEqual([
    [1, null, false],
    [2, null, false],
    [1, "2", false],
    [1, null, true],
    [2, null, true],
    [1, "4", false],
  ]);
});

it("borne la première page et ne mélange pas les extraits de deux boîtes", async () => {
  const { recherche, appels } = chercherEnsemble((compte, suite) => {
    const p = page(
      Array.from({ length: 30 }, (_, i) => String(i + (suite ? 30 : 0))),
      "suite",
    );
    if (compte === 2) for (const r of p.resultats) r.date -= 100;
    return {
      ...p,
      compte,
      en_ligne: compte === 2 ? "indisponible" : "complete",
      curseur_suivant: suite ? null : "suite",
    };
  });
  await recherche.chercher({ ...reunie, taille: undefined, enLigne: true });
  flush();
  expect(fils(recherche)).toHaveLength(30);
  expect(recherche.etat()).toMatchObject({
    page: { en_ligne: "indisponible" },
  });
  await recherche.suite();
  flush();
  expect(new Set(fils(recherche)).size).toBe(60);
  expect(appels.mock.calls).toEqual([
    [1, null, false],
    [2, null, false],
    [1, "suite", false],
  ]);
});

it("le raccourci de sélection globale refuse aussi une réponse partielle sur une seule page", async () => {
  const { recherche } = chercherEnsemble((compte) => ({
    ...page(["a"]),
    compte,
    en_ligne: compte === 1 ? "complete" : "indisponible",
  }));
  const d = { ...reunie, enLigne: true };
  const lot = creerLotRecherche(
    recherche,
    { compte: 1, appliquerRecherche: vi.fn() },
    d,
  );
  await recherche.chercher(d);
  flush();
  await lot.tout();
  flush();
  expect(lot.erreur()).toBe(true);
  expect(lot.nombre()).toBe(0);
});

it("changer de boîte pendant le complément ne conserve pas les anciens fils", async () => {
  const attente = reponseRetenue<PageRecherche>();
  const recherche = creerRecherche(
    vi
      .fn()
      .mockResolvedValueOnce(page(["a"]))
      .mockReturnValueOnce(attente.promise),
  );
  await recherche.chercher(demande);
  const reprise = recherche.chercher({
    ...demande,
    reunie: true,
    enLigne: true,
  });
  flush();
  expect(recherche.etat().statut).toBe("chargement");
  attente.resolve(page([]));
  await reprise;
});

it("refuse d’annoncer un résultat vide si la réponse ne vient pas de la boîte demandée", async () => {
  const { recherche } = chercherEnsemble(() => page([]));
  await recherche.chercher(reunie);
  flush();
  expect(recherche.etat().statut).toBe("erreur");
  chercherEnsemble((compte) => ({ ...page([]), compte }));
  const retiree = creerRecherche(lecteurRecherche(8));
  await retiree.chercher(reunie);
  flush();
  expect(retiree.etat().statut).toBe("erreur");
});

it.each([
  { selection: undefined },
  { curseur_suivant: "suite" },
  { en_ligne: "indisponible" as const },
])("annule Tout sélectionner si une boîte répond avec %j", async (erreur) => {
  const { recherche, lot } = chercherEnsemble((compte, _, selection) => {
    const p = { ...page(["a", "b"]), compte };
    return selection
      ? { ...p, selection: ["a", "b"], ...(compte === 2 && erreur) }
      : p;
  });
  await recherche.chercher(reunie);
  flush();
  await lot.tout();
  flush();
  expect(lot.erreur()).toBe(true);
  expect(lot.nombre()).toBe(0);
});

it("ne reprend pas une page distante quand la messagerie d’une boîte ne répond plus", async () => {
  const { recherche } = chercherEnsemble((compte, suite) => ({
    ...page(["a", "b"], "suite"),
    compte,
    en_ligne: suite ? "indisponible" : "complete",
  }));
  await recherche.chercher({ ...reunie, enLigne: true });
  await recherche.suite();
  flush();
  expect(recherche.etat()).toMatchObject({ suite: "echec" });
  expect(fils(recherche)).toEqual(["1:a", "2:a"]);
});
