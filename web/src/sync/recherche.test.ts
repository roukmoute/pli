import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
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
