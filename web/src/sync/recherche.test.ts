import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import {
  cheminDesResultats,
  cheminDuResultat,
  cherchable,
  creerRecherche,
  type Demande,
  demandeDesResultats,
  estPerimetre,
  lireRecherche,
  type PageRecherche,
  perimetreDe,
} from "./recherche";

const demande: Demande = {
  requete: "facture",
  perimetre: "reception",
  tri: false,
};

function page(fils: string[], suite: string | null = null): PageRecherche {
  return {
    compte: 1,
    requete: "facture",
    perimetre: "reception",
    inclure_tri: false,
    resultats: fils.map((fil, rang) => ({
      fil,
      message: `1-1-${rang + 1}`,
      objet: `Facture ${fil}`,
      expediteur: { nom: "Noa", adresse: "noa@recette.test" },
      extrait: "",
      date: 100 - rang,
      non_lu: false,
      trouvees: 1,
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
  for (const valeur of ["reception", "tri", "de_cote", "dossier/12"])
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
    tri: true,
  });
  expect(cheminDesResultats(demande)).toBe(
    "/recherche?requete=facture&perimetre=reception",
  );
  expect(
    demandeDesResultats("?requete=%20facture%20&perimetre=flux&tri=0"),
  ).toEqual({
    requete: "facture",
    perimetre: "flux",
    tri: false,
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
