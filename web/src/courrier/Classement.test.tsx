import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import catalogue from "../../tests/dossiers.json";
import { fil, page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { croiser, oublierVeilles, Veille } from "../../tests/veille";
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

interface Demande {
  type: string;
  vue: DestinationTri;
  cibles: string[];
  vers: DestinationTri;
}

type Listes = Partial<Record<DestinationTri, Fil[]>>;

// Le faux serveur classe les fils d’une liste à l’autre et garde les décisions du tri.
function ouvrir(route: string, listes: Listes) {
  oublierVeilles();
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
    // Visite du Flux : la précédente, et la présentation déjà vue.
    visite: { precedente: null as number | null, presentee: true },
    visites: 0,
    presentations: 0,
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
      if (chemin === "/feed/visit") {
        serveur.visites++;
        return Response.json(serveur.visite);
      }
      if (chemin === "/feed/presentation") {
        serveur.presentations++;
        return new Response(null, { status: 204 });
      }
      if (chemin === "/operations") {
        const demande: Demande = JSON.parse(String(init?.body));
        serveur.demandes.push(demande);
        await serveur.retenue;
        if (demande.type !== "changer_destination") {
          // La Corbeille retire le fil ; une pile le laisse où il est.
          if (demande.type === "corbeille")
            serveur.listes[demande.vue] = serveur.listes[demande.vue].filter(
              (f) => !demande.cibles.includes(f.id),
            );
          serveur.revision++;
          return Response.json({
            ...demande,
            etat: "confirmee",
            revision: serveur.revision,
            resultats: demande.cibles.map((id) => ({ id, etat: "confirme" })),
          });
        }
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
// Les gestes d’une carte du Flux s’ouvrent dans son menu.
async function gestes(carte: HTMLElement) {
  fireEvent.click(
    within(carte).getByRole("button", { name: "Gestes de la lettre" }),
  );
  return within(
    await within(carte).findByRole("group", { name: "Gestes de la lettre" }),
  );
}

it("présente le Flux en cartes, de la plus récente à la plus ancienne, sans lu ni non-lu", async () => {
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
  // Comme dans The Feed, une carte ne dit ni lu ni non lu.
  for (const id of ["a", "b"]) {
    const ouvreur = within(carte(id)).getByRole("button", {
      name: new RegExp(`Lettre ${id}`),
    });
    expect(ouvreur.textContent?.startsWith(`${INFOLETTRE}Lettre ${id}`)).toBe(
      true,
    );
  }
  // La date de la lettre est celle du fil, à la seconde.
  expect(carte("b").querySelector("time")?.getAttribute("datetime")).toBe(
    "1970-01-01T00:00:30.000Z",
  );
  // Chaque carte se coche ; son menu la classe ailleurs que dans le Flux.
  within(carte("b")).getByRole("checkbox", { name: "Sélectionner Lettre b" });
  expect(view.queryByRole("button", { name: /^Classer/ })).toBeNull();
  const menu = await gestes(carte("b"));
  expect(commandes(carte("b"))).toEqual([
    "Classer en Réception",
    "Classer dans les Justificatifs",
  ]);
  expect(menu.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Transférer",
    "Classer en Réception",
    "Classer dans les Justificatifs",
    "Mettre de côté",
    "Supprimer cette lettre",
    "Les recevoir en Réception",
    "Les ranger dans les Justificatifs",
  ]);
  expect(menu.getByText(`Lettres de ${INFOLETTRE}`)).toBeTruthy();
});

it("déplie la lettre d’une carte à l’approche de l’écran, sans la marquer lue", async () => {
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
  expect(attente()).toBe("Chargement de la lettre…");
  // Loin de l’écran, rien n’est demandé.
  croiser(carte("a"), false);
  expect(serveur.corps).toEqual([]);
  croiser(carte("a"), true);
  const cadre = await within(carte("a")).findByTitle("Contenu du message");
  expect(cadre.getAttribute("srcdoc")).toContain("Texte de 1-1-40");
  expect(serveur.corps).toEqual(["1-1-40"]);
  // Une seconde approche ne redemande rien.
  croiser(carte("a"), true);
  expect(serveur.corps).toEqual(["1-1-40"]);
  // Comme dans un fil, les images distantes attendent l’autorisation et les pièces
  // suivent la lettre ; rien n’est marqué comme lu.
  within(carte("a")).getByRole("button", { name: /images distantes/ });
  expect(within(carte("a")).getAllByText("recu.pdf").length).toBeGreaterThan(0);
  expect(serveur.ouvertures).toEqual([]);
  // « Voir plus… » agrandit la lettre, puis la ramène à sa hauteur.
  const plus = within(carte("a")).getByRole("button", { name: "Voir plus…" });
  expect(plus.getAttribute("aria-expanded")).toBe("false");
  expect(cadre.parentElement?.dataset.deplie).toBeUndefined();
  fireEvent.click(plus);
  await waitFor(() => expect(plus.getAttribute("aria-expanded")).toBe("true"));
  expect(plus.textContent).toBe("Voir moins");
  expect(cadre.parentElement?.dataset.deplie).toBe("oui");
  fireEvent.click(plus);
  await waitFor(() =>
    expect(cadre.parentElement?.dataset.deplie).toBeUndefined(),
  );

  croiser(carte("b"), true);
  await waitFor(() =>
    expect(within(carte("b")).getByRole("status").textContent).toBe(
      "Lettre indisponible pour le moment.",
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
  const classer = (await gestes(carte("b"))).getByRole("button", {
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
  // Comme chez HEY, l’annonce paraît en bulle, dans la zone qui suit la barre du haut.
  const zone = annonce().parentElement;
  expect(zone?.hasAttribute("data-bulles")).toBe(true);
  expect(zone?.previousElementSibling?.tagName).toBe("HEADER");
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
  const classer = async (id: string) =>
    fireEvent.click(
      (await gestes(carte(id))).getByRole("button", {
        name: "Classer dans les Justificatifs",
      }),
    );
  // Dernière carte : le focus remonte sur celle qui la précède, sans faire défiler.
  const bouton = (await gestes(carte("b"))).getByRole("button", {
    name: "Classer dans les Justificatifs",
  });
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  fireEvent.click(bouton);
  expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
  focus.mockRestore();
  await waitFor(() => expect(lignes()).toEqual(["a"]));
  expect((document.activeElement as HTMLElement).dataset.fil).toBe("a");
  await classer("a");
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
      (await gestes(carte("a"))).getByRole("button", {
        name: "Classer en Réception",
      }),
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
  fireEvent.click(recu.view.getByRole("button", { name: "Classer…" }));
  fireEvent.click(
    await recu.view.findByRole("button", { name: "Classer dans le Flux" }),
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

it("met de côté, supprime ou envoie ailleurs les lettres de l’expéditeur depuis le menu d’une carte", async () => {
  const { view, serveur, carte, annonce } = ouvrir("/flux", {
    flux: [
      lettre("a", 40, INFOLETTRE),
      lettre("b", 30, INFOLETTRE),
      lettre("c", 20, INFOLETTRE),
    ],
  });
  await view.findByRole("article", { name: "Lettre a" });
  // Échap replie le menu et rend le focus à son bouton.
  const menu = await gestes(carte("a"));
  const bouton = within(carte("a")).getByRole("button", {
    name: "Gestes de la lettre",
  });
  expect(bouton.getAttribute("aria-describedby")).toBe("objet-a");
  fireEvent.keyDown(menu.getByRole("button", { name: "Transférer" }), {
    key: "Escape",
  });
  await waitFor(() =>
    expect(within(carte("a")).queryByRole("group")).toBeNull(),
  );
  expect(document.activeElement).toBe(bouton);
  fireEvent.click(
    (await gestes(carte("a"))).getByRole("button", { name: "Mettre de côté" }),
  );
  await waitFor(() =>
    expect(serveur.demandes).toMatchObject([
      { type: "marquer_pile", vue: "flux", cibles: ["a"], pile: "de_cote" },
    ]),
  );
  expect(within(carte("a")).queryByRole("group")).toBeNull();
  fireEvent.click(
    (await gestes(carte("b"))).getByRole("button", {
      name: "Supprimer cette lettre",
    }),
  );
  await waitFor(() => expect(lignes()).toEqual(["a", "c"]));
  expect((document.activeElement as HTMLElement).dataset.fil).toBe("c");
  expect(serveur.demandes[1]).toMatchObject({
    type: "corbeille",
    vue: "flux",
    cibles: ["b"],
  });
  await waitFor(() =>
    expect(document.querySelector("[data-annonces]")?.textContent).toBe(
      "1 fil mis dans la Corbeille",
    ),
  );
  // Les lettres de l’expéditeur, présentes et à venir, suivent sa nouvelle décision.
  fireEvent.click(
    (await gestes(carte("c"))).getByRole("button", {
      name: "Les ranger dans les Justificatifs",
    }),
  );
  await waitFor(() =>
    expect(within(annonce()).getByRole("status").textContent).toBe(
      `Les prochains messages de ${INFOLETTRE} iront dans les Justificatifs.`,
    ),
  );
  expect(serveur.choix).toEqual([
    {
      adresse: INFOLETTRE,
      decision: "accepte",
      destination: "justificatifs",
      revision_attendue: 4,
    },
  ]);
  expect(lignes()).toEqual(["a", "c"]);
});

it("transfère la lettre d’une carte par F ou par son menu", async () => {
  const { view, carte } = ouvrir("/flux", {
    flux: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
  });
  await view.findByRole("article", { name: "Lettre a" });
  // F, hors d’une carte, ne transfère rien.
  fireEvent.keyDown(document.body, { key: "f" });
  expect(window.location.pathname).toBe("/flux");
  within(carte("b"))
    .getByRole("button", { name: /Lettre b/ })
    .focus();
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "f" });
  await waitFor(() =>
    expect(window.location.pathname).toMatch(/^\/ecrire\/[0-9a-f-]+$/),
  );
  // F transfère la lettre de la carte qui a le focus.
  await waitFor(() =>
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContain(
      "/api/v1/messages/1-1-30/forward",
    ),
  );
  window.history.back();
  await view.findByRole("article", { name: "Lettre a" });
  const menu = await gestes(carte("a"));
  const transferer = menu.getByRole("button", { name: "Transférer" });
  expect(transferer.getAttribute("aria-keyshortcuts")).toBe("F");
  fireEvent.click(transferer);
  await waitFor(() =>
    expect(window.location.pathname).toMatch(/^\/ecrire\/[0-9a-f-]+$/),
  );
});

it("marque les lettres arrivées depuis la visite précédente, lue une fois par boîte", async () => {
  const { view, serveur } = ouvrir("/flux", {
    flux: [
      lettre("a", 40, INFOLETTRE),
      lettre("b", 30, INFOLETTRE),
      lettre("c", 20, INFOLETTRE),
    ],
  });
  serveur.visite = { precedente: 25, presentee: true };
  await view.findByText("Nouveau depuis votre dernière visite");
  const elements = Array.from(
    view.getByRole("list", { name: "Flux" }).children,
  ).map((li) => (li as HTMLElement).dataset.carte ?? li.textContent);
  expect(elements).toEqual([
    "Nouveau depuis votre dernière visite",
    "a",
    "b",
    "",
    "c",
  ]);
  // Revenir d’une lettre au Flux ne redemande pas la visite.
  fireEvent.click(view.getByRole("button", { name: /Lettre c/ }));
  await view.findByRole("heading", { name: "Lettre c" });
  fireEvent.click(view.getByRole("button", { name: /Retour/ }));
  await view.findByRole("article", { name: "Lettre c" });
  expect(serveur.visites).toBe(1);
});

it("ne marque rien à la première visite, ni quand toutes les lettres sont anciennes", async () => {
  for (const precedente of [null, 50]) {
    const { view, serveur } = ouvrir("/flux", {
      flux: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
    });
    serveur.visite = { precedente, presentee: true };
    await view.findByRole("article", { name: "Lettre a" });
    await waitFor(() => expect(serveur.visites).toBe(1));
    expect(view.getByRole("list", { name: "Flux" }).children).toHaveLength(2);
    expect(view.queryByText("Nouveau depuis votre dernière visite")).toBeNull();
    view.unmount();
  }
});

it("ne compte pas comme nouvelle une lettre datée de la visite précédente", async () => {
  const { view, serveur } = ouvrir("/flux", {
    flux: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
  });
  serveur.visite = { precedente: 30, presentee: true };
  await view.findByText("Nouveau depuis votre dernière visite");
  const elements = Array.from(
    view.getByRole("list", { name: "Flux" }).children,
  ).map((li) => (li as HTMLElement).dataset.carte ?? li.textContent);
  expect(elements).toEqual([
    "Nouveau depuis votre dernière visite",
    "a",
    "",
    "b",
  ]);
});

it("coiffe toutes les lettres arrivées depuis la visite, sans ligne de séparation", async () => {
  const erreurs = vi.spyOn(console, "error");
  const { view, serveur } = ouvrir("/flux", {
    flux: [lettre("a", 40, INFOLETTRE), lettre("b", 30, INFOLETTRE)],
  });
  serveur.visite = { precedente: 10, presentee: true };
  await view.findByText("Nouveau depuis votre dernière visite");
  const elements = Array.from(
    view.getByRole("list", { name: "Flux" }).children,
  ).map((li) => (li as HTMLElement).dataset.carte ?? li.textContent);
  expect(elements).toEqual(["Nouveau depuis votre dernière visite", "a", "b"]);
  expect(erreurs).not.toHaveBeenCalled();
  erreurs.mockRestore();
});

it("présente le Flux en trois cartes à la première visite de la boîte", async () => {
  const { view, serveur } = ouvrir("/flux", {
    flux: [lettre("a", 40, INFOLETTRE)],
  });
  serveur.visite = { precedente: null, presentee: false };
  const titre = await view.findByRole("heading", {
    name: "Découvrons le Flux",
    level: 2,
  });
  expect(titre.closest("section")?.textContent).toContain("1 / 3");
  view.getByText(
    "Les lettres d’information, les nouvelles et les mises à jour de vos expéditeurs arrivent ici, déjà ouvertes, de la plus récente à la plus ancienne.",
  );
  fireEvent.click(view.getByRole("button", { name: "Suivant" }));
  const deuxieme = await view.findByRole("heading", {
    name: "Lisez, et laissez couler…",
  });
  expect(deuxieme.closest("section")?.textContent).toContain("2 / 3");
  fireEvent.click(view.getByRole("button", { name: "Suivant" }));
  await view.findByRole("heading", { name: "C’est libérateur !" });
  expect(view.queryByRole("button", { name: "Suivant" })).toBeNull();
  expect(serveur.presentations).toBe(0);
  fireEvent.click(view.getByRole("button", { name: "Compris" }));
  await waitFor(() =>
    expect(view.queryByRole("heading", { name: /libérateur/ })).toBeNull(),
  );
  expect(serveur.presentations).toBe(1);
});
