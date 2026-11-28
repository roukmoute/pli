import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import catalogue from "../../tests/dossiers.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { ApiError } from "./api";
import {
  creerArborescence,
  creerDossier,
  modifierDossier,
  nomCourt,
  parentDe,
  parentsPossibles,
} from "./arborescence";
import { lireArborescence, lireDossiers, visibles } from "./pages-api";
import { ressource } from "./ressource";
import type { Dossier } from "./vues";

const { inbox, atelier, masque } = catalogue as Record<string, Dossier>;
function dossier(
  id: number,
  path: string,
  delimiter: string | null = "/",
): Dossier {
  return { id, path, delimiter, role: null, hidden: false, selectable: true };
}
const devis = dossier(20, "Atelier/Devis");
const annee = dossier(21, "Atelier/Devis/2026");
const voisin = dossier(22, "Atelier2");
const plat = dossier(23, "Sans.sous-dossier", null);
// Son chemin commence comme celui d’un dossier sans délimiteur, sans lui appartenir.
const homonyme = dossier(24, "Sans.sous-dossiernulle part");
const tous = [inbox, atelier, devis, annee, voisin, plat, homonyme];

afterEach(() => {
  vi.unstubAllGlobals();
});

it("nomme un dossier sans le chemin de ses parents", () => {
  expect(nomCourt(devis)).toBe("Devis");
  expect(nomCourt(annee)).toBe("2026");
  expect(nomCourt(atelier)).toBe("Atelier");
  expect(nomCourt(dossier(30, "Projets::Plans", "::"))).toBe("Plans");
  // Sans délimiteur, le chemin entier est le nom.
  expect(nomCourt(plat)).toBe("Sans.sous-dossier");
});

it("retrouve le parent d’un dossier, absent à la racine", () => {
  expect(parentDe(tous, devis)).toBe(atelier);
  expect(parentDe(tous, annee)).toBe(devis);
  expect(parentDe(tous, atelier)).toBeUndefined();
  // « Atelier2 » n’est pas rangé sous « Atelier ».
  expect(parentDe(tous, voisin)).toBeUndefined();
  expect(parentDe(tous, plat)).toBeUndefined();
  expect(parentDe([atelier], annee)).toBeUndefined();
});

it("propose comme parents les dossiers qui acceptent des sous-dossiers, hors du dossier déplacé et des siens", () => {
  const acceptants = [inbox, atelier, devis, annee, voisin, homonyme];
  expect(parentsPossibles(tous)).toEqual(acceptants);
  expect(parentsPossibles(tous, atelier)).toEqual([inbox, voisin, homonyme]);
  expect(parentsPossibles(tous, devis)).toEqual([
    inbox,
    atelier,
    voisin,
    homonyme,
  ]);
  expect(parentsPossibles(tous, annee)).toEqual([
    inbox,
    atelier,
    devis,
    voisin,
    homonyme,
  ]);
  // Sans délimiteur, un dossier n’a aucun sous-dossier à écarter.
  expect(parentsPossibles(tous, plat)).toEqual(acceptants);
});

it("demande la création et la modification au serveur et rend sa liste entière", async () => {
  const appels: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      appels.push([String(url), init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ folders: [inbox, masque] });
    }),
  );
  expect(await creerDossier("Devis", atelier.id)).toEqual([inbox, masque]);
  expect(
    await modifierDossier(20, { action: "renommer", nom: "Factures" }),
  ).toEqual([inbox, masque]);
  expect(appels).toEqual([
    ["/api/v1/folders", "POST", { nom: "Devis", parent: atelier.id }],
    ["/api/v1/folders/20", "PATCH", { action: "renommer", nom: "Factures" }],
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ folders: null })),
  );
  await expect(creerDossier("Devis", null)).rejects.toThrow(
    "Liste de dossiers illisible.",
  );
  await expect(modifierDossier(20, { action: "masquer" })).rejects.toThrow(
    "Liste de dossiers illisible.",
  );
});

it("lit l’arborescence entière et réserve les dossiers visibles au catalogue", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ folders: [inbox, masque, atelier] })),
  );
  expect(await lireArborescence()).toEqual([inbox, masque, atelier]);
  expect(await lireDossiers()).toEqual([inbox, atelier]);
  expect(visibles([masque])).toEqual([]);
});

function ouvrir(api: Parameters<typeof creerArborescence>[1]) {
  const visible = ressource(async () => [inbox]);
  return { visible, arborescence: creerArborescence(visible, api) };
}

it("publie d’un même geste la liste entière et le catalogue visible", async () => {
  const creee = [inbox, atelier, masque];
  const retenue = reponseRetenue<Dossier[]>();
  const api = {
    lire: vi.fn(async () => [inbox]),
    creer: vi.fn(() => retenue.promise),
    modifier: vi.fn(async () => [inbox, masque]),
  };
  const { visible, arborescence } = ouvrir(api);
  expect(arborescence.etat()).toEqual({ statut: "chargement" });
  expect(arborescence.enCours()).toBe(false);

  const creation = arborescence.creer("Atelier", null);
  flush();
  expect(arborescence.enCours()).toBe(true);
  // Un second geste attend la fin du premier.
  expect(await arborescence.modifier(2, { action: "masquer" })).toBe(false);
  expect(api.modifier).not.toHaveBeenCalled();
  retenue.resolve(creee);
  expect(await creation).toBe(true);
  flush();
  expect(arborescence.enCours()).toBe(false);
  expect(arborescence.echec()).toBeUndefined();
  expect(api.creer.mock.calls).toEqual([["Atelier", null]]);
  expect(arborescence.etat()).toEqual({
    statut: "pret",
    valeur: creee,
    perime: false,
  });
  // Le menu et les choix de classement ignorent le dossier masqué.
  expect(visible.valeur()).toEqual([inbox, atelier]);

  expect(await arborescence.modifier(2, { action: "masquer" })).toBe(true);
  expect(api.modifier.mock.calls).toEqual([[2, { action: "masquer" }]]);
  expect(visible.valeur()).toEqual([inbox]);
  flush();
  expect(arborescence.etat()).toMatchObject({ valeur: [inbox, masque] });
});

it("retient le code du refus, ou la panne, et laisse les listes en l’état", async () => {
  const api = {
    lire: vi.fn(async () => [inbox, atelier]),
    creer: vi
      .fn<() => Promise<Dossier[]>>()
      .mockRejectedValueOnce(new ApiError(409, "dossier_existant", "Déjà là."))
      .mockRejectedValueOnce(new Error("coupure"))
      .mockReturnValueOnce(new Promise(() => {})),
    modifier: vi.fn(),
  };
  const { visible, arborescence } = ouvrir(api);
  await arborescence.charger();
  flush();

  expect(await arborescence.creer("Atelier", null)).toBe(false);
  flush();
  expect(arborescence.echec()).toBe("dossier_existant");
  expect(arborescence.enCours()).toBe(false);
  expect(arborescence.etat()).toMatchObject({ valeur: [inbox, atelier] });
  expect(visible.valeur()).toBeUndefined();
  arborescence.oublier();
  flush();
  expect(arborescence.echec()).toBeUndefined();

  expect(await arborescence.creer("Atelier", null)).toBe(false);
  flush();
  expect(arborescence.echec()).toBe("panne");
  // Le geste suivant efface l’échec dès son départ.
  void arborescence.creer("Atelier", null);
  flush();
  expect(arborescence.echec()).toBeUndefined();
  expect(arborescence.enCours()).toBe(true);
});

it("relit l’arborescence à chaque ouverture, même si une lecture voyage encore", async () => {
  const api = {
    lire: vi
      .fn<() => Promise<Dossier[]>>()
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce([inbox, masque]),
    creer: vi.fn(),
    modifier: vi.fn(),
  };
  const { arborescence } = ouvrir(api);
  void arborescence.charger();
  await arborescence.charger();
  expect(api.lire).toHaveBeenCalledTimes(2);
  flush();
  expect(arborescence.etat()).toMatchObject({ valeur: [inbox, masque] });
});
