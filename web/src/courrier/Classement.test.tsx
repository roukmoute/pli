import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import catalogue from "../../tests/dossiers.json";
import { fil, page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import App from "../App";
import type { DestinationTri, Dossier, Fil } from "../sync";
import { listeDe } from "./Classement";

// jsdom fournit HTMLDialogElement sans l’ouverture modale native du navigateur.
const prototypeDialogue = HTMLDialogElement.prototype;
const ouvertureNative = Object.getOwnPropertyDescriptor(
  prototypeDialogue,
  "showModal",
);
beforeAll(() => {
  if (!ouvertureNative)
    Object.defineProperty(prototypeDialogue, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
});
afterAll(() => {
  if (!ouvertureNative) Reflect.deleteProperty(prototypeDialogue, "showModal");
});
afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

const { inbox, atelier, archives } = catalogue as Record<string, Dossier>;
const INFOLETTRE = "lettre@recette.test";
const CAISSE = "caisse@recette.test";

// Lettre d’un fil : son identifiant suit la date du fil.
function lettre(id: string, date: number, adresse: string, nonLu = true): Fil {
  return {
    ...fil(id, date, nonLu),
    expediteur: { nom: null, adresse },
    message: `1-1-${date}`,
  };
}

// jsdom n’observe aucune intersection : le test dit quand une carte approche de l’écran.
const veilles = new Set<Veille>();
class Veille {
  cibles: Element[] = [];
  constructor(readonly prevenir: IntersectionObserverCallback) {
    veilles.add(this);
  }
  observe(cible: Element) {
    this.cibles.push(cible);
  }
  disconnect() {
    veilles.delete(this);
  }
}
function croiser(carte: HTMLElement, visible: boolean) {
  for (const veille of [...veilles]) {
    const cibles = veille.cibles.filter((cible) => carte.contains(cible));
    if (cibles.length)
      veille.prevenir(
        cibles.map(
          (target) =>
            ({ target, isIntersecting: visible }) as IntersectionObserverEntry,
        ),
        veille as unknown as IntersectionObserver,
      );
  }
}

interface Demande {
  type: string;
  vue: DestinationTri;
  cibles: string[];
  vers: DestinationTri;
}

type Listes = Partial<Record<DestinationTri, Fil[]>>;

// Le faux serveur classe les fils d’une liste à l’autre et garde les décisions du tri.
function ouvrir(route: string, listes: Listes) {
  veilles.clear();
  const serveur = {
    listes: { reception: [], flux: [], justificatifs: [], ...listes },
    revision: 2,
    refus: [] as string[],
    retenue: Promise.resolve(),
    demandes: [] as Demande[],
    corps: [] as string[],
    ouvertures: [] as string[],
    indisponibles: [] as string[],
    // Décision connue par adresse, puis choix envoyés pour les prochains messages.
    decisions: new Map([
      [INFOLETTRE, { etat: "accepte", destination: "flux", revision: 4 }],
    ]),
    lectures: [] as string[],
    choix: [] as object[],
    reponseAuChoix: 200,
    choixRetenu: Promise.resolve(),
  };
  const liste = (vue: DestinationTri) =>
    Response.json({
      ...page(serveur.listes[vue], null, serveur.revision),
      vue,
      total: serveur.listes[vue].length,
    });
  vi.stubGlobal("IntersectionObserver", Veille);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const chemin = String(url).replace("/api/v1", "");
      if (chemin === "/session")
        return Response.json({
          account_id: 3,
          address: "noa@recette.test",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        });
      if (chemin === "/folders")
        return Response.json({ folders: [inbox, atelier, archives] });
      const vue = chemin.match(/^\/views\/(reception|flux|justificatifs)$/);
      if (vue) return liste(vue[1] as DestinationTri);
      if (chemin === "/views/favoris" || chemin === "/folders/2/messages")
        return Response.json({
          ...page(serveur.listes.reception, null, serveur.revision),
          vue: chemin === "/views/favoris" ? "favoris" : undefined,
          dossier: chemin === "/views/favoris" ? undefined : 2,
        });
      if (chemin === "/operations") {
        const demande: Demande = JSON.parse(String(init?.body));
        serveur.demandes.push(demande);
        await serveur.retenue;
        const classes = demande.cibles.filter(
          (id) => !serveur.refus.includes(id),
        );
        const depart = serveur.listes[demande.vue];
        serveur.listes[demande.vers].push(
          ...depart.filter((f) => classes.includes(f.id)),
        );
        serveur.listes[demande.vue] = depart.filter(
          (f) => !classes.includes(f.id),
        );
        serveur.revision++;
        return Response.json({
          ...demande,
          etat: classes.length ? "confirmee" : "refusee",
          revision: serveur.revision,
          resultats: demande.cibles.map((id) => ({
            id,
            etat: classes.includes(id) ? "confirme" : "refuse",
          })),
        });
      }
      if (chemin.startsWith("/screener/decisions?")) {
        const adresse = new URLSearchParams(chemin.split("?")[1]).get(
          "adresse",
        ) as string;
        serveur.lectures.push(adresse);
        const decision = serveur.decisions.get(adresse);
        if (!decision)
          return Response.json(
            { code: "expediteur_introuvable", message: "Aucune décision." },
            { status: 404 },
          );
        return Response.json({ adresse, date_decision: 9, ...decision });
      }
      if (chemin === "/screener/decisions") {
        const choix = JSON.parse(String(init?.body));
        serveur.choix.push(choix);
        await serveur.choixRetenu;
        if (serveur.reponseAuChoix === 500)
          return Response.json(
            { code: "panne", message: "Panne." },
            { status: 500 },
          );
        const connue = serveur.decisions.get(choix.adresse);
        const decision =
          serveur.reponseAuChoix === 409
            ? { ...connue, revision: 7 }
            : { etat: "accepte", destination: choix.destination, revision: 5 };
        return Response.json(
          {
            compte: 3,
            revision_compte: serveur.revision,
            decision: {
              adresse: choix.adresse,
              date_decision: 9,
              ...decision,
            },
          },
          { status: serveur.reponseAuChoix },
        );
      }
      if (chemin.startsWith("/threads/")) {
        const id = decodeURIComponent(chemin.slice("/threads/".length));
        const connu = Object.values(serveur.listes)
          .flat()
          .find((f) => f.id === id);
        return Response.json([
          {
            id: connu?.message || `${id}-1`,
            objet: `Lettre ${id}`,
            nom: "Noa",
            adresse: "noa@recette.test",
            destinataires: {},
            date: 1735689600,
            non_lu: false,
          },
        ]);
      }
      const ouverture = chemin.match(/^\/messages\/(.+)\/open$/);
      if (ouverture) {
        serveur.ouvertures.push(ouverture[1]);
        return Response.json({
          fil: "a",
          revision: serveur.revision,
          non_lus: {},
        });
      }
      const corps = chemin.match(/^\/messages\/([^/]+)$/);
      if (corps) {
        serveur.corps.push(corps[1]);
        if (serveur.indisponibles.includes(corps[1]))
          return Response.json({ etat: "indisponible" });
        return Response.json({
          etat: "disponible",
          version: 1,
          contenu: {
            html: `<p>Texte de ${corps[1]}</p><img src="cid:pli-0">`,
            images: [
              { type: "distante", url: "https://images.recette.test/a" },
            ],
            pieces: [{ nom: "recu.pdf", mime: "application/pdf", taille: 9 }],
          },
        });
      }
      throw new Error(`Route inattendue ${url}`);
    }),
  );
  window.history.replaceState(null, "", route);
  const view = render(() => <App />);
  const carte = (id: string) =>
    view.getByRole("article", { name: `Lettre ${id}` });
  const ligne = (id: string) =>
    view.getByRole("button", { name: new RegExp(`Lettre ${id}`) });
  return {
    view,
    serveur,
    carte,
    ligne,
    // Rangée de la liste qui porte ce fil, avec ses commandes.
    rangee: (id: string) => ligne(id).closest("li") as HTMLElement,
    annonce: () => view.getByRole("complementary"),
    sansAnnonce: () => view.queryByRole("complementary") === null,
    retenir() {
      const retenue = reponseRetenue<void>();
      serveur.retenue = retenue.promise;
      return () => retenue.resolve();
    },
  };
}

const lignes = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-fil]")).map(
    (ligne) => ligne.dataset.fil,
  );
const commandes = (zone: HTMLElement) =>
  within(zone)
    .getAllByRole("button", { name: /^Classer/ })
    .map((bouton) => bouton.textContent);

it("présente le Flux en cartes, de la plus récente à la plus ancienne, lues ou non", async () => {
  const { view, carte } = ouvrir("/flux", {
    flux: [
      lettre("a", 40, INFOLETTRE),
      lettre("b", 30, INFOLETTRE, false),
      lettre("c", 20, INFOLETTRE),
    ],
  });
  await view.findByRole("article", { name: "Lettre a" });
  // Une seule suite chronologique : pas de sections « Nouveaux » et « Déjà vus ».
  expect(lignes()).toEqual(["a", "b", "c"]);
  expect(view.queryByRole("heading", { name: "Nouveaux" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Déjà vus" })).toBeNull();
  expect(view.getByRole("list", { name: "Flux" }).children).toHaveLength(3);
  const ouvreur = within(carte("b")).getByRole("button", { name: /Lettre b/ });
  expect(ouvreur.textContent).toContain("Lu");
  expect(ouvreur.textContent).toContain(INFOLETTRE);
  expect(
    within(carte("a")).getByRole("button", { name: /Lettre a/ }).textContent,
  ).toContain("Non lu");
  // La date de la lettre est celle du fil, à la seconde.
  expect(carte("b").querySelector("time")?.getAttribute("datetime")).toBe(
    "1970-01-01T00:00:30.000Z",
  );
  // Chaque carte se coche et se classe ailleurs que dans le Flux.
  within(carte("b")).getByRole("checkbox", { name: "Sélectionner Lettre b" });
  expect(commandes(carte("b"))).toEqual([
    "Classer en Réception",
    "Classer dans les Justificatifs",
  ]);
});

it("charge l’aperçu d’une carte à l’approche de l’écran, sans ouvrir le message", async () => {
  const sansLettre = { ...lettre("d", 10, INFOLETTRE), message: undefined };
  const { view, serveur, carte } = ouvrir("/flux", {
    flux: [
      lettre("a", 40, INFOLETTRE),
      lettre("b", 30, INFOLETTRE),
      sansLettre,
    ],
  });
  serveur.indisponibles = ["1-1-30"];
  await view.findByRole("article", { name: "Lettre a" });
  const attente = () => within(carte("a")).getByRole("status").textContent;
  expect(attente()).toBe("Chargement de l’aperçu…");
  // Loin de l’écran, rien n’est demandé.
  croiser(carte("a"), false);
  expect(serveur.corps).toEqual([]);
  croiser(carte("a"), true);
  const cadre = await within(carte("a")).findByTitle("Aperçu du message");
  expect(cadre.getAttribute("srcdoc")).toContain("Texte de 1-1-40");
  expect(cadre.getAttribute("tabindex")).toBe("-1");
  expect(serveur.corps).toEqual(["1-1-40"]);
  // Une seconde approche ne redemande rien.
  croiser(carte("a"), true);
  expect(serveur.corps).toEqual(["1-1-40"]);
  // L’aperçu ne propose ni images distantes ni pièces, et ne marque rien comme lu.
  expect(view.queryByRole("button", { name: /images distantes/ })).toBeNull();
  expect(view.queryByRole("list", { name: "Pièces du courrier" })).toBeNull();
  expect(view.queryByText("recu.pdf")).toBeNull();
  expect(serveur.ouvertures).toEqual([]);

  croiser(carte("b"), true);
  await waitFor(() =>
    expect(within(carte("b")).getByRole("status").textContent).toBe(
      "Aperçu indisponible pour le moment.",
    ),
  );
  // Sans lettre désignée, la carte montre l’extrait de la liste.
  expect(within(carte("d")).queryByRole("status")).toBeNull();
  within(carte("d")).getByText("Extrait de la lettre");
});

it("rejoint la lettre dans son fil et retrouve sa carte au retour", async () => {
  const { view, carte } = ouvrir("/flux", {
    flux: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
  });
  await view.findByRole("article", { name: "Lettre a" });
  fireEvent.click(within(carte("b")).getByRole("button", { name: /Lettre b/ }));
  await view.findByRole("heading", { name: "Lettre b" });
  expect(window.location.pathname).toBe("/fil/b/message/1-1-30");
  fireEvent.click(view.getByRole("button", { name: /Retour/ }));
  await view.findByRole("article", { name: "Lettre b" });
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.fil).toBe("b"),
  );
});

it("classe une carte d’un geste, puis étend ce choix aux prochains messages à part", async () => {
  const { view, serveur, carte, annonce, sansAnnonce, retenir } = ouvrir(
    "/flux",
    {
      flux: [
        lettre("a", 40, INFOLETTRE),
        lettre("b", 30, INFOLETTRE),
        lettre("c", 20, INFOLETTRE),
      ],
    },
  );
  await view.findByRole("article", { name: "Lettre a" });
  expect(sansAnnonce()).toBe(true);
  const liberer = retenir();
  const classer = within(carte("b")).getByRole("button", {
    name: "Classer en Réception",
  });
  // La commande se rapporte à l’objet de sa carte.
  expect(classer.getAttribute("aria-describedby")).toBe("objet-b");
  fireEvent.click(classer);
  // La carte quitte le Flux dès le geste et le focus rejoint la suivante.
  await waitFor(() => expect(lignes()).toEqual(["a", "c"]));
  expect((document.activeElement as HTMLElement).dataset.fil).toBe("c");
  expect(serveur.demandes).toMatchObject([
    {
      type: "changer_destination",
      vue: "flux",
      cibles: ["b"],
      vers: "reception",
    },
  ]);
  expect(sansAnnonce()).toBe(true);
  liberer();
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      "1 fil classé en Réception. ",
    ),
  );
  // La décision de l’infolettre envoie au Flux : elle peut suivre, par un geste distinct.
  const etendre = await within(annonce()).findByRole("button", {
    name: `Y classer aussi les prochains messages de ${INFOLETTRE}`,
  });
  expect(serveur.lectures).toEqual([INFOLETTRE]);
  expect(serveur.choix).toEqual([]);
  expect(within(annonce()).queryByRole("alert")).toBeNull();
  const choix = reponseRetenue<void>();
  serveur.choixRetenu = choix.promise;
  fireEvent.click(etendre);
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      "1 fil classé en Réception. Enregistrement de ce choix…",
    ),
  );
  expect(
    within(annonce()).queryByRole("button", { name: /prochains messages/ }),
  ).toBeNull();
  choix.resolve();
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      `1 fil classé en Réception. Les prochains messages de ${INFOLETTRE} iront en Réception.`,
    ),
  );
  expect(serveur.choix).toEqual([
    {
      adresse: INFOLETTRE,
      decision: "accepte",
      destination: "reception",
      revision_attendue: 4,
    },
  ]);
  fireEvent.click(
    within(annonce()).getByRole("button", { name: "Fermer l’annonce" }),
  );
  await waitFor(() => expect(sansAnnonce()).toBe(true));
});

it("replace le focus sur la carte précédente, puis sur le titre quand le Flux se vide", async () => {
  const { view, carte } = ouvrir("/flux", {
    flux: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
  });
  await view.findByRole("article", { name: "Lettre a" });
  const classer = (id: string) =>
    fireEvent.click(
      within(carte(id)).getByRole("button", {
        name: "Classer dans les Justificatifs",
      }),
    );
  // Dernière carte : le focus remonte sur celle qui la précède, sans faire défiler.
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  classer("b");
  expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
  focus.mockRestore();
  await waitFor(() => expect(lignes()).toEqual(["a"]));
  expect((document.activeElement as HTMLElement).dataset.fil).toBe("a");
  classer("a");
  await view.findByText("Aucune lettre dans le Flux.");
  expect(document.activeElement).toBe(
    view.getByRole("heading", { name: "Flux" }),
  );
});

it("dit quand la décision a changé entre-temps ou n’a pas pu être enregistrée", async () => {
  for (const [statut, alerte] of [
    [
      409,
      "La décision prise pour cet expéditeur a changé entre-temps : rien n’a été modifié.",
    ],
    [500, "Ce choix n’a pas pu être enregistré."],
  ] as const) {
    const { view, serveur, carte, annonce } = ouvrir("/flux", {
      flux: [lettre("a", 40, INFOLETTRE)],
    });
    serveur.reponseAuChoix = statut;
    await view.findByRole("article", { name: "Lettre a" });
    fireEvent.click(
      within(carte("a")).getByRole("button", { name: "Classer en Réception" }),
    );
    fireEvent.click(
      await view.findByRole("button", { name: /prochains messages/ }),
    );
    await waitFor(() =>
      expect(within(annonce()).getByRole("alert").textContent).toBe(alerte),
    );
    // Le classement de la lettre reste acquis, sans promesse pour les suivantes.
    expect(within(annonce()).getByRole("status").textContent).toBe(
      "1 fil classé en Réception. ",
    );
    view.unmount();
  }
});

it("présente les Justificatifs en liste compacte et classe un reçu sans proposer de règle absente", async () => {
  const { view, serveur, rangee, ligne, annonce } = ouvrir("/justificatifs", {
    justificatifs: [lettre("a", 40, CAISSE), lettre("b", 30, CAISSE, false)],
  });
  await view.findByRole("button", { name: /Lettre a/ });
  expect(lignes()).toEqual(["a", "b"]);
  expect(
    view.getByRole("list", { name: "Justificatifs" }).children,
  ).toHaveLength(2);
  expect(view.queryByRole("article")).toBeNull();
  // Expéditeur, objet et date : ni extrait ni nombre de messages.
  expect(ligne("a").textContent).toContain(CAISSE);
  expect(view.queryByText("Extrait de la lettre")).toBeNull();
  expect(ligne("a").textContent).not.toContain("messages");
  expect(rangee("a").dataset.compacte).toBe("oui");
  within(rangee("a")).getByRole("checkbox", { name: "Sélectionner Lettre a" });
  expect(commandes(rangee("a"))).toEqual([
    "Classer en Réception",
    "Classer dans le Flux",
  ]);
  fireEvent.click(
    within(rangee("a")).getByRole("button", { name: "Classer dans le Flux" }),
  );
  await waitFor(() => expect(lignes()).toEqual(["b"]));
  expect(serveur.demandes).toMatchObject([
    {
      type: "changer_destination",
      vue: "justificatifs",
      cibles: ["a"],
      vers: "flux",
    },
  ]);
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      "1 fil classé dans le Flux. ",
    ),
  );
  // La caisse n’a aucune décision : il n’y a rien à étendre.
  await waitFor(() => expect(serveur.lectures).toEqual([CAISSE]));
  expect(
    within(annonce()).queryByRole("button", { name: /prochains messages/ }),
  ).toBeNull();
  // Ouvert depuis la liste, le reçu se rejoint dans son fil.
  fireEvent.click(ligne("b"));
  await view.findByRole("heading", { name: "Lettre b" });
  expect(window.location.pathname).toBe("/fil/b/message/1-1-30");
});

it("dit qu’une liste classée est vide", async () => {
  const recus = ouvrir("/justificatifs", {});
  await recus.view.findByText("Aucun justificatif.");
  expect(recus.view.queryByText("Aucun nouveau fil.")).toBeNull();
  recus.view.unmount();
  const flux = ouvrir("/flux", {});
  await flux.view.findByText("Aucune lettre dans le Flux.");
});

it("classe la sélection de la Réception par le groupe Plus et annonce les refus", async () => {
  const { view, serveur, ligne, annonce, retenir } = ouvrir("/reception", {
    reception: [
      lettre("a", 40, CAISSE),
      lettre("b", 30, CAISSE),
      lettre("c", 20, INFOLETTRE),
    ],
  });
  await view.findByRole("button", { name: /Lettre a/ });
  const cocher = (id: string) =>
    fireEvent.click(
      within(ligne(id).closest("li") as HTMLElement).getByRole("checkbox"),
    );
  cocher("a");
  cocher("b");
  cocher("c");
  fireEvent.click(await view.findByRole("button", { name: "Plus" }));
  await view.findByRole("button", { name: "Déplacer" });
  // Depuis la Réception, on classe dans le Flux ou dans les Justificatifs.
  expect(
    view
      .getAllByRole("button", { name: /^Classer/ })
      .map((bouton) => bouton.textContent),
  ).toEqual(["Classer dans le Flux", "Classer dans les Justificatifs"]);
  serveur.refus = ["b", "c"];
  const liberer = retenir();
  fireEvent.click(
    view.getByRole("button", { name: "Classer dans les Justificatifs" }),
  );
  await waitFor(() => expect(lignes()).toEqual([]));
  await view.findByText(/Classement en attente pour 3 fils\./);
  liberer();
  // Les fils refusés reviennent, et l’annonce compte les deux issues.
  await waitFor(() => expect(lignes()).toEqual(["b", "c"]));
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      "1 fil classé dans les Justificatifs. ",
    ),
  );
  expect(within(annonce()).getByRole("alert").textContent).toBe(
    "2 fils n’ont pas pu être classés.",
  );
  expect(serveur.demandes).toMatchObject([
    { vue: "reception", cibles: ["a", "b", "c"], vers: "justificatifs" },
  ]);
  // Deux expéditeurs : aucune décision n’est lue ni proposée.
  expect(serveur.lectures).toEqual([]);

  // Les fils refusés sont revenus cochés. Un seul refus s’accorde au singulier,
  // sans phrase de classement.
  serveur.refus = ["b"];
  cocher("c");
  fireEvent.click(await view.findByRole("button", { name: "Plus" }));
  await view.findByRole("button", { name: "Déplacer" });
  fireEvent.click(view.getByRole("button", { name: "Classer dans le Flux" }));
  await waitFor(() =>
    expect(within(annonce()).getByRole("alert").textContent).toBe(
      "1 fil n’a pas pu être classé.",
    ),
  );
  expect(within(annonce()).getByRole("status").textContent).toBe("");
});

it("classe deux fils du même expéditeur en proposant sa décision", async () => {
  const { view, serveur, ligne, annonce } = ouvrir("/reception", {
    reception: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
  });
  await view.findByRole("button", { name: /Lettre a/ });
  for (const id of ["a", "b"])
    fireEvent.click(
      within(ligne(id).closest("li") as HTMLElement).getByRole("checkbox"),
    );
  fireEvent.click(await view.findByRole("button", { name: "Plus" }));
  await view.findByRole("button", { name: "Déplacer" });
  fireEvent.click(
    view.getByRole("button", { name: "Classer dans les Justificatifs" }),
  );
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      "2 fils classés dans les Justificatifs. ",
    ),
  );
  await within(annonce()).findByRole("button", {
    name: `Y classer aussi les prochains messages de ${INFOLETTRE}`,
  });
  expect(serveur.lectures).toEqual([INFOLETTRE]);
});

it("classe le fil ouvert depuis la Réception, mais rien depuis un dossier ou les Favoris", async () => {
  const recu = ouvrir("/reception", { reception: [lettre("a", 40, CAISSE)] });
  fireEvent.click(await recu.view.findByRole("button", { name: /Lettre a/ }));
  await recu.view.findByRole("heading", { name: "Lettre a" });
  fireEvent.click(recu.view.getByRole("button", { name: "Plus" }));
  await recu.view.findByRole("button", { name: "Déplacer" });
  fireEvent.click(
    recu.view.getByRole("button", { name: "Classer dans le Flux" }),
  );
  // Le fil a quitté sa liste : l’écran y revient.
  await recu.view.findByRole("heading", { name: "Réception" });
  expect(recu.serveur.demandes).toMatchObject([
    { vue: "reception", cibles: ["a"], vers: "flux" },
  ]);
  recu.view.unmount();

  for (const route of ["/dossier/2", "/favoris"]) {
    const ailleurs = ouvrir(route, { reception: [lettre("a", 40, CAISSE)] });
    fireEvent.click(
      within(
        (
          await ailleurs.view.findByRole("button", { name: /Lettre a/ })
        ).closest("li") as HTMLElement,
      ).getByRole("checkbox"),
    );
    fireEvent.click(await ailleurs.view.findByRole("button", { name: "Plus" }));
    await ailleurs.view.findByRole("button", { name: "Déplacer" });
    ailleurs.view.getByRole("button", { name: "Déplacer" });
    expect(
      ailleurs.view.queryByRole("button", { name: /^Classer/ }),
    ).toBeNull();
    ailleurs.view.unmount();
  }
});

it("reconnaît les trois listes de classement", () => {
  expect(["reception", "flux", "justificatifs"].map(listeDe)).toEqual([
    "reception",
    "flux",
    "justificatifs",
  ]);
  expect(listeDe("favoris")).toBeUndefined();
  expect(listeDe("dossier/2")).toBeUndefined();
});
