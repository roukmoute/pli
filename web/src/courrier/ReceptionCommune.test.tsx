import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { fil } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { actionsUnifiees } from "../sync/actions-unifiees";
import * as cache from "../sync/cache";
import * as onglet from "../sync/onglet";
import {
  creerReceptionCommune,
  type PageCommune,
} from "../sync/reception-unifiee";
import * as session from "../sync/session";
import ReceptionCommune from "./ReceptionCommune";

// jsdom ne fournit pas l’ouverture native du dialogue.
const modal = Object.getOwnPropertyDescriptor(
  HTMLDialogElement.prototype,
  "showModal",
);
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});
afterAll(() => {
  if (modal)
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", modal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});
const { nav } = vi.hoisted(() => ({ nav: vi.fn() }));
vi.mock("@solidjs/router", () => ({ useNavigate: () => nav }));
afterEach(() => {
  vi.restoreAllMocks();
  nav.mockReset();
});
const alice = "alice@recette.test",
  bob = "bob@recette.test";
const boites = [
  {
    id: 1,
    adresse: alice,
    etiquette: { nom: "Perso", couleur: 0 },
    total: 1,
    revision: 20,
    en_attente: 0,
  },
  {
    id: 2,
    adresse: bob,
    etiquette: { nom: "Pro", couleur: 2 },
    total: 2,
    revision: 7,
    en_attente: 1,
  },
];
const page: PageCommune = {
  taille: 2,
  boites,
  nouveaux: [{ ...fil("bleu", 22), compte: 1 }],
  deja_vus: [{ ...fil("vert", 21, false), compte: 2 }],
  total: 3,
  curseur_suivant: "suite",
};
const pret = () =>
  vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined);
function monter(
  charger = vi.fn<() => Promise<PageCommune>>().mockResolvedValue(page),
  conserver = pret(),
) {
  const reception = creerReceptionCommune(
    charger,
    () => () => {},
    async (d) => {
      const p = await charger();
      const fils = [...p.nouveaux, ...p.deja_vus];
      const boites = p.boites.map((b) => ({
        ...b,
        total:
          d.ajout || p.curseur_suivant
            ? b.total
            : fils.filter((f) => f.compte === b.id).length,
      }));
      return {
        boites,
        remplaces: d.ajout ? [] : boites.map((b) => b.id),
        modifies: d.ajout ? [] : fils,
        retires: {},
        suivants: d.ajout ? fils : [],
      };
    },
  );
  const actions = actionsUnifiees(
    reception.actualiser,
    () => reception.fenetre()?.boites ?? [],
  );
  const vue = render(() => (
    <ReceptionCommune
      vue="reception"
      titre="Réception"
      compte={1}
      reception={reception}
      actions={actions}
      conserver={conserver}
    />
  ));
  return { ...vue, reception, actions, charger, conserver };
}

it("regroupe les expéditeurs en attente puis rend l’accès direct dès qu’il ne reste qu’une boîte", async () => {
  const v = monter();
  v.charger.mockResolvedValueOnce({
    ...page,
    boites: [
      { ...boites[0], en_attente: 6 },
      { ...boites[1], en_attente: 8 },
      { ...boites[0], id: 3, adresse: "carol@recette.test" },
    ],
  });
  await v.reception.actualiser();
  const resume = v.getByText("Nouveaux expéditeurs", { selector: "summary" });
  expect(resume.querySelector("strong")?.textContent).toBe("14");
  const panneau = resume.closest("details") as HTMLDetailsElement;
  expect(panneau.open).toBe(false);
  fireEvent.click(resume);
  const choix = within(panneau).getAllByRole("button");
  expect(choix).toHaveLength(2);
  expect(choix[0].textContent).toContain(alice);
  expect(choix[0].querySelector("strong")?.textContent).toBe("6");
  expect(choix[1].textContent).toContain(bob);
  expect(choix[1].querySelector("strong")?.textContent).toBe("8");
  fireEvent.keyDown(choix[1], { key: "Escape" });
  expect(panneau.open).toBe(false);
  expect(document.activeElement).toBe(resume);
  fireEvent.click(resume);
  fireEvent.click(choix[0]);
  expect(nav).toHaveBeenCalledWith("/nouveaux-expediteurs", {
    state: { retour: "/reception", origine: "reception" },
  });

  await v.reception.actualiser();
  expect(panneau.isConnected).toBe(false);
  expect(
    v.getByRole("button", { name: `Nouveaux expéditeurs · ${bob} 1` }).title,
  ).toBe(bob);
  v.charger.mockResolvedValueOnce({ ...page, boites: [boites[0]] });
  await v.reception.actualiser();
  expect(v.queryByText("Nouveaux expéditeurs")).toBeNull();
});

it("affiche les adresses même pour une boîte vide, permet le filtre et choisit l’identité avant une rédaction", async () => {
  const v = monter();
  await v.reception.actualiser();
  // Repliée d’abord, la liste des boîtes réunies s’ouvre depuis son résumé.
  const resumeBoites = v.getByText("2 boîtes réunies");
  const depliant = resumeBoites.closest("details") as HTMLDetailsElement;
  expect(depliant.open).toBe(false);
  fireEvent.click(resumeBoites);
  expect(depliant.open).toBe(true);
  const groupes = within(
    v.getByRole("list", { name: "Boîtes réunies dans Réception" }),
  );
  fireEvent.click(
    groupes.getByRole("button", { name: /alice@recette.test.*1 fil/ }),
  );
  expect(nav).toHaveBeenCalledWith("/reception/boite", expect.anything());
  expect(groupes.getByRole("button", { name: `${alice} 1 fil` })).toBeDefined();
  expect(groupes.getByRole("button", { name: `${bob} 2 fils` })).toBeDefined();
  const adresses = Array.from(
    v.container.querySelectorAll("[data-fil] small"),
    (n) => [
      n.textContent,
      n.getAttribute("title"),
      n.getAttribute("data-couleur"),
    ],
  );
  expect(adresses).toEqual([
    ["Perso", alice, "0"],
    ["Pro", bob, "2"],
  ]);
  const ligne = v.container.querySelector('[data-fil="1:bleu"]') as HTMLElement;
  fireEvent.click(ligne);
  expect(nav).toHaveBeenCalledWith("/fil/bleu", {
    state: { retour: "/reception", origine: "reception" },
  });
  const resume = v.getByLabelText("Écrire", { selector: "summary" });
  // L’icône se tait : le résumé ne se nomme qu’une fois « Écrire ».
  expect(resume.querySelector("svg")?.closest("[aria-hidden=true]")).not.toBe(
    null,
  );
  const choix = resume.parentElement as HTMLDetailsElement;
  choix.open = true;
  const premiere = v.getByRole("button", { name: alice });
  premiere.focus();
  // Échap replie le choix de la boîte et rend le focus au résumé.
  expect(fireEvent.keyDown(premiere, { key: "Escape" })).toBe(false);
  expect(choix.open).toBe(false);
  expect(document.activeElement).toBe(resume);
  choix.open = true;
  fireEvent.click(v.getByRole("button", { name: alice }));
  expect(nav).toHaveBeenCalledWith("/ecrire", expect.anything());
  const lire = vi
    .spyOn(session, "lireSession")
    .mockResolvedValue({ account_id: 2, address: bob, expires_at: 2222222222 });
  const basculer = vi
    .spyOn(cache, "basculerAppareil")
    .mockResolvedValue(undefined);
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  fireEvent.click(v.getByRole("button", { name: bob }));
  await waitFor(() => expect(changer).toHaveBeenCalledWith(2, "/ecrire"));
  expect(lire).toHaveBeenCalledWith(2);
  expect(basculer).toHaveBeenCalledWith(
    expect.objectContaining({ address: bob }),
  );
  v.conserver.mockResolvedValueOnce("Une pièce jointe est en cours.");
  fireEvent.click(v.getByRole("button", { name: /Nouveaux expéditeurs/ }));
  await v.findByText("Une pièce jointe est en cours.");
  expect(changer).toHaveBeenCalledTimes(1);
  lire.mockRejectedValueOnce(new Error("refus"));
  fireEvent.click(groupes.getByRole("button", { name: /bob@recette.test/ }));
  await v.findByText("Cette boîte est indisponible. Réessayez.");
  v.charger.mockResolvedValueOnce({
    ...page,
    boites: [boites[0], { ...boites[1], total: 0 }],
    deja_vus: [],
    curseur_suivant: null,
  });
  await v.reception.actualiser();
  expect(
    groupes.getByRole("button", { name: /bob@recette.test.*0 fil/ }),
  ).toBeDefined();
});

it("résume au singulier une seule boîte réunie", async () => {
  const v = monter(
    vi.fn<() => Promise<PageCommune>>().mockResolvedValue({
      ...page,
      boites: [boites[0]],
      deja_vus: [],
      curseur_suivant: null,
    }),
  );
  await v.reception.actualiser();
  expect((await v.findByText(/boîtes? réunies?$/)).textContent).toBe(
    "1 boîte réunie",
  );
});

it("recharge après un échec et conserve les deux sections en poursuivant une page", async () => {
  const suite = {
    ...page,
    nouveaux: [],
    deja_vus: [{ ...fil("ancien", 10, false), compte: 1 }],
    curseur_suivant: null,
  };
  const charger = vi
    .fn<() => Promise<PageCommune>>()
    .mockRejectedValueOnce(Error("coupure"))
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(suite);
  const v = monter(charger);
  expect(v.getByRole("status").textContent).toContain("Chargement");
  await v.reception.actualiser();
  fireEvent.click(v.getByRole("button", { name: "Réessayer" }));
  const suivant = await v.findByRole("button", {
    name: "Afficher les fils suivants",
  });
  fireEvent.click(suivant);
  await v.findByText("Lettre ancien");
  expect(
    v.container.querySelectorAll('[data-section="deja_vus"] [data-fil]').length,
  ).toBe(2);
  expect(v.queryByRole("alert")).toBeNull();
  expect(
    v.queryByRole("button", { name: "Afficher les fils suivants" }),
  ).toBeNull();
});

it("choisit le dossier d’une seule boîte, attend sa confirmation et rend le fil refusé à la sélection", async () => {
  const v = monter();
  await v.reception.actualiser();
  const demandes: {
    compte: string | null;
    chemin: string;
    body: Record<string, unknown>;
  }[] = [];
  let premierChoix = true;
  const dossier = (id: number, path: string, role: string | null) => ({
    id,
    path,
    role,
    hidden: false,
    selectable: true,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const compte = new Headers(init.headers).get("X-Pli-Compte");
      const chemin = new URL(url, "http://localhost").pathname;
      const body = JSON.parse(String(init.body || "{}"));
      demandes.push({ compte, chemin, body });
      if (chemin.endsWith("/folders"))
        return Response.json({
          folders:
            compte === "1"
              ? [
                  dossier(5, "Classement", null),
                  dossier(6, "INBOX", "inbox"),
                  { ...dossier(7, "Masqué", null), hidden: true },
                  { ...dossier(8, "Parent", null), selectable: false },
                ]
              : [dossier(6, "Archives", "archive")],
        });
      if (chemin.endsWith("/folders/archive")) {
        if (premierChoix) {
          premierChoix = false;
          return Response.json({ message: "erreur" }, { status: 409 });
        }
        return Response.json({});
      }
      return Response.json({
        etat: "confirmee",
        revision: 8,
        resultats: body.cibles.map((id: string) => ({
          id,
          etat: compte === "2" ? "refuse" : "confirme",
        })),
      });
    }),
  );
  fireEvent.click(
    v.getByRole("checkbox", { name: "Sélectionner les fils affichés" }),
  );
  const archiver = await v.findByRole("button", {
    name: "Archiver la sélection",
  });
  fireEvent.click(archiver);
  const dialog = await v.findByRole("dialog", {
    name: `Dossier des archives · ${alice}`,
  });
  expect(archiver.hasAttribute("disabled")).toBe(true);
  expect(v.queryByText("Ce dossier n’a pas pu être retenu.")).toBeNull();
  expect(within(dialog).queryByText("Masqué")).toBeNull();
  expect(within(dialog).queryByText("Parent")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Classement" }));
  await v.findByText("Ce dossier n’a pas pu être retenu.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Classement" }));
  await v.findByText("Modification non confirmée pour 1 fil.");
  expect(
    demandes
      .filter((d) => d.chemin.endsWith("/operations"))
      .map((d) => [d.compte, d.body.cibles]),
  ).toEqual([
    ["1", ["bleu"]],
    ["2", ["vert"]],
  ]);
  expect(
    demandes.find((d) => d.chemin.endsWith("/folders/archive")),
  ).toMatchObject({ compte: "1", body: { dossier: 5 } });
  expect(
    (
      v.getByRole("checkbox", {
        name: "Sélectionner Lettre vert",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
});

it("laisse le fil coché à l’annulation et signale la boîte dont les dossiers sont indisponibles", async () => {
  const v = monter();
  await v.reception.actualiser();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ folders: [] }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  fireEvent.click(
    v.getByRole("checkbox", { name: "Sélectionner Lettre bleu" }),
  );
  const archiver = await v.findByRole("button", {
    name: "Archiver la sélection",
  });
  fireEvent.click(archiver);
  fireEvent.click(await v.findByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(archiver.hasAttribute("disabled")).toBe(false));
  fireEvent.click(archiver);
  await v.findByText(`Les archives de ${alice} sont indisponibles. Réessayez.`);
  expect(fetch).toHaveBeenCalledTimes(2);
  const stop = reponseRetenue();
  fetch.mockReturnValueOnce(stop.promise);
  fireEvent.click(archiver);
  v.unmount();
  stop.resolve(Response.json({ folders: [] }));
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("marque, supprime et présente tous les états de sélection y compris une liste vide", async () => {
  const v = monter();
  await v.reception.actualiser();
  const operations: { type: string; cibles: string[] }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const op = JSON.parse(String(init.body));
      operations.push(op);
      return Response.json({
        etat: "confirmee",
        revision: 3,
        resultats: op.cibles.map((id: string) => ({ id, etat: "confirme" })),
      });
    }),
  );
  const seule = { ...page, deja_vus: [], curseur_suivant: null };
  v.charger.mockResolvedValue(seule);
  await v.reception.actualiser();
  const tous = () =>
    v.getByRole("checkbox", {
      name: "Sélectionner les fils affichés",
    }) as HTMLInputElement;
  fireEvent.click(
    v.getByRole("checkbox", { name: "Sélectionner Lettre bleu" }),
  );
  await waitFor(() => expect(tous().checked).toBe(true));
  for (const [nom, type] of [
    ["Marquer comme lu", "lu"],
    ["Marquer comme non lu", "non_lu"],
    ["Supprimer la sélection", "corbeille"],
  ]) {
    fireEvent.click(await v.findByRole("button", { name: nom }));
    await waitFor(() =>
      expect(operations.at(-1)).toMatchObject({ type, cibles: ["bleu"] }),
    );
    await waitFor(() => expect(tous().checked).toBe(false));
    fireEvent.click(tous());
  }
  v.charger.mockResolvedValue({ ...seule, nouveaux: [] });
  await v.reception.actualiser();
  await waitFor(() => expect(tous().checked).toBe(false));
  expect(
    v.getByRole("heading", { name: "Nouveaux" }).closest("section")
      ?.textContent,
  ).toContain("Aucun nouveau fil.");
  expect(
    v.getByRole("heading", { name: "Déjà vus" }).closest("section")
      ?.textContent,
  ).toContain("Aucun fil déjà vu.");
});

it("rappelle les pages à l’approche du bas et retrouve le défilement au retour du fil", async () => {
  const v = monter();
  await v.reception.actualiser();
  const zone = v.getByRole("main");
  Object.defineProperties(zone, {
    scrollHeight: { value: 1200 },
    clientHeight: { value: 400 },
  });
  const avant = v.charger.mock.calls.length;
  zone.scrollTop = 200;
  fireEvent.scroll(zone);
  expect(v.charger).toHaveBeenCalledTimes(avant);
  v.charger.mockResolvedValue({
    ...page,
    nouveaux: [{ ...fil("dernier", 1), compte: 2 }],
    deja_vus: [],
    curseur_suivant: null,
  });
  zone.scrollTop = 201;
  fireEvent.scroll(zone);
  await waitFor(() => expect(v.charger).toHaveBeenCalledTimes(avant + 1));
  expect(v.reception.position.haut).toBe(201);
  v.unmount();
  const retour = render(() => (
    <ReceptionCommune
      vue="reception"
      titre="Réception"
      compte={1}
      reception={v.reception}
      actions={v.actions}
      conserver={v.conserver}
    />
  ));
  await waitFor(() => expect(retour.getByRole("main").scrollTop).toBe(201));
});

it("retrouve sa sélection au retour d’un fil ouvert par erreur", async () => {
  const v = monter();
  await v.reception.actualiser();
  for (const objet of ["Lettre bleu", "Lettre vert"])
    fireEvent.click(
      await v.findByRole("checkbox", { name: `Sélectionner ${objet}` }),
    );
  // Le fil ouvert démonte la Réception réunie ; le retour la remonte.
  v.unmount();
  const retour = render(() => (
    <ReceptionCommune
      vue="reception"
      titre="Réception"
      compte={1}
      reception={v.reception}
      actions={v.actions}
      conserver={v.conserver}
    />
  ));
  for (const objet of ["Lettre bleu", "Lettre vert"])
    expect(
      (
        (await retour.findByRole("checkbox", {
          name: `Sélectionner ${objet}`,
        })) as HTMLInputElement
      ).checked,
    ).toBe(true);
  expect(
    document.querySelector('[aria-live="polite"][aria-atomic="true"]')
      ?.textContent,
  ).toBe("2 fils sélectionnés sur 2");
});

it("écarte la navigation terminée après la fermeture du courrier", async () => {
  const v = monter();
  await v.reception.actualiser();
  const ok = reponseRetenue<undefined>();
  vi.spyOn(session, "lireSession").mockResolvedValue({
    account_id: 2,
    address: bob,
    expires_at: 2222222222,
  });
  const basculer = vi
    .spyOn(cache, "basculerAppareil")
    .mockReturnValue(ok.promise);
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  fireEvent.click(v.getByRole("button", { name: /Nouveaux expéditeurs/ }));
  await waitFor(() => expect(basculer).toHaveBeenCalledTimes(1));
  v.unmount();
  ok.resolve(undefined);
  await ok.promise;
  expect(changer).not.toHaveBeenCalled();
});

it("rouvre le choix des archives après une annulation sans conserver l’échec précédent", async () => {
  const v = monter();
  await v.reception.actualiser();
  const dossier = {
    id: 13,
    path: "Atelier",
    role: null,
    hidden: false,
    selectable: true,
  };
  const liste = () => Response.json({ folders: [dossier] });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(liste())
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(liste());
  vi.stubGlobal("fetch", fetch);
  fireEvent.click(
    v.getByRole("checkbox", { name: "Sélectionner Lettre bleu" }),
  );
  const archiver = await v.findByRole("button", {
    name: "Archiver la sélection",
  });
  fireEvent.click(archiver);
  fireEvent.click(await v.findByRole("button", { name: "Atelier" }));
  await v.findByText("Ce dossier n’a pas pu être retenu.");
  fireEvent.click(v.getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(archiver.hasAttribute("disabled")).toBe(false));
  fireEvent.click(archiver);
  await v.findByRole("button", { name: "Atelier" });
  expect(v.queryByText("Ce dossier n’a pas pu être retenu.")).toBeNull();
  v.unmount();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("coche au clavier les fils des deux boîtes, annonce leur nombre et vide la sélection par Échap", async () => {
  const v = monter();
  await v.reception.actualiser();
  await v.findByRole("checkbox", { name: "Sélectionner Lettre vert" });
  const annonce = () =>
    document.querySelector('[aria-live="polite"][aria-atomic="true"]')
      ?.textContent;
  expect(annonce()).toBe("");
  // Ctrl+A coche les fils affichés, de l’une et l’autre boîte.
  expect(fireEvent.keyDown(document.body, { key: "a", ctrlKey: true })).toBe(
    false,
  );
  await waitFor(() => expect(annonce()).toBe("2 fils sélectionnés sur 2"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(annonce()).toBe(""));
  // Maj+J étend la sélection depuis la ligne au focus.
  const lignes = Array.from(
    document.querySelectorAll<HTMLElement>("[data-fil]"),
  );
  lignes[0].focus();
  fireEvent.keyDown(lignes[0], { key: "J", shiftKey: true });
  await waitFor(() => expect(annonce()).toBe("2 fils sélectionnés sur 2"));
  expect(document.activeElement).toBe(lignes[1]);
  fireEvent.click(
    v.getByRole("checkbox", { name: "Sélectionner Lettre vert" }),
  );
  await waitFor(() => expect(annonce()).toBe("1 fil sélectionné sur 2"));
});

it("retrouve la sélection laissée avant d’ouvrir une autre boîte, réduite aux fils montrés", async () => {
  sessionStorage.setItem(
    "pli.reception-commune",
    JSON.stringify({ choisis: ["1:bleu", "9:disparu"], haut: 0 }),
  );
  const v = monter();
  await v.reception.actualiser();
  const bleu = (await v.findByRole("checkbox", {
    name: "Sélectionner Lettre bleu",
  })) as HTMLInputElement;
  await waitFor(() => expect(bleu.checked).toBe(true));
  expect(
    (
      v.getByRole("checkbox", {
        name: "Sélectionner Lettre vert",
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
  expect(
    document.querySelector('[aria-live="polite"][aria-atomic="true"]')
      ?.textContent,
  ).toBe("1 fil sélectionné sur 2");
  expect(sessionStorage.getItem("pli.reception-commune")).toBeNull();
  // Ouvrir le fil de l’autre boîte laisse la sélection à l’onglet.
  vi.spyOn(session, "lireSession").mockResolvedValue({
    account_id: 2,
    address: bob,
    expires_at: 2222222222,
  });
  vi.spyOn(cache, "basculerAppareil").mockResolvedValue(undefined);
  const changer = vi
    .spyOn(onglet, "ouvrirDansBoite")
    .mockImplementation(() => {});
  fireEvent.click(v.getByRole("button", { name: /Lettre vert/ }));
  await waitFor(() => expect(changer).toHaveBeenCalledWith(2, "/fil/vert"));
  expect(
    JSON.parse(sessionStorage.getItem("pli.reception-commune") ?? ""),
  ).toEqual({ vue: "reception", choisis: ["1:bleu"], haut: 0 });
  sessionStorage.clear();
});

it("oublie la reprise quand le navigateur rend la page depuis son cache", async () => {
  const v = monter();
  await v.reception.actualiser();
  const reprise = JSON.stringify({ choisis: ["1:bleu"], haut: 0 });
  sessionStorage.setItem("pli.reception-commune", reprise);
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: false }),
  );
  expect(sessionStorage.getItem("pli.reception-commune")).toBe(reprise);
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true }),
  );
  expect(sessionStorage.getItem("pli.reception-commune")).toBeNull();
  // Démontée, la Réception réunie n’écoute plus.
  sessionStorage.setItem("pli.reception-commune", reprise);
  v.unmount();
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true }),
  );
  expect(sessionStorage.getItem("pli.reception-commune")).toBe(reprise);
  sessionStorage.clear();
});

it("ouvre la barre d’outils de la sélection, range dans une pile par sa touche et se ferme", async () => {
  const v = monter();
  await v.reception.actualiser();
  const operations: { type: string; cibles: string[]; pile?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const op = JSON.parse(String(init.body));
      operations.push(op);
      return Response.json({
        etat: "confirmee",
        revision: 3,
        resultats: op.cibles.map((id: string) => ({ id, etat: "confirme" })),
      });
    }),
  );
  const barre = () =>
    v.queryByRole("toolbar", { name: "Actions sur la sélection" });
  expect(barre()).toBeNull();
  fireEvent.click(
    await v.findByRole("checkbox", { name: "Sélectionner Lettre vert" }),
  );
  const outils = await v.findByRole("toolbar", {
    name: "Actions sur la sélection",
  });
  expect(outils.closest("[data-actif]")).not.toBeNull();
  expect(
    within(outils)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-keyshortcuts")),
  ).toEqual(["L", "A", "Shift+I", "Shift+U", "E", "Delete #", "Escape"]);
  // A met de côté le fil coché, dans sa propre boîte.
  fireEvent.keyDown(document.body, { key: "a" });
  await waitFor(() =>
    expect(operations.at(-1)).toMatchObject({
      type: "marquer_pile",
      pile: "de_cote",
      cibles: ["vert"],
    }),
  );
  await waitFor(() => expect(barre()).toBeNull());
  fireEvent.click(
    v.getByRole("checkbox", { name: "Sélectionner Lettre bleu" }),
  );
  fireEvent.click(
    await v.findByRole("button", { name: "Fermer la sélection" }),
  );
  await waitFor(() => expect(barre()).toBeNull());
  expect(operations).toHaveLength(1);
});
