import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../../tests/reponse-retenue";
import type { Courrier } from "../../sync";
import { type Fiche, type Profil, personnes, vignette } from "./api";
import Page from "./Fiche";

const lieu: { hash: string; state?: { fil: string; nom: string } } = {
  hash: "#lea%40recette.test",
  state: { fil: "un", nom: "Léa" },
};
const naviguer = vi.fn();
vi.mock("@solidjs/router", () => ({
  useLocation: () => lieu,
  useNavigate: () => naviguer,
}));
const adresse = "lea@recette.test";
function preparer(
  nom: string | null = "Léa",
  options: Partial<Profil> = {},
  attente?: Promise<void>,
) {
  const fiche: Fiche = {
    compte: 3,
    adresse,
    nom,
    origine: adresse,
    version: 0,
    jours: null,
    decision: null,
    etiquettes: ["Stage"],
    profil: {
      nom: "",
      principal: adresse,
      autre: "",
      note: "",
      photo: "",
      etiquette: "",
      notifier: false,
      masquer: false,
      grouper: false,
      ...options,
    },
  };
  const fil = {
    id: "projet",
    objet: "Un projet",
    date: 1704110400,
    nom: "Nom du message",
    adresse,
    extrait: "Bonjour",
    non_lu: true,
    nombre: 2,
  };
  const ecrireA = vi.fn(() => ({ id: "message" }));
  const actualiserFils = vi.fn();
  const serveur = vi.fn(async (url: string, init: RequestInit) => {
    const params = new URL(url, location.href).searchParams;
    if (url.includes("/threads")) {
      if (params.has("fil"))
        return Response.json({
          compte: 3,
          fils: [
            {
              ...fil,
              id: "autre",
              objet: "Autre",
              nombre: 1,
              adresse: null,
              nom: null,
            },
          ],
          suite: false,
        });
      return Response.json({
        compte: 3,
        fils: params.get("sens") === "a" ? [] : [fil],
        suite: params.get("sens") !== "a",
      });
    }
    if (init.method === "PUT") {
      const corps = JSON.parse(String(init.body));
      if (url.endsWith("/recycling")) return Response.json({ aussitot: 0 });
      if (url.endsWith("/delivery"))
        fiche.decision = {
          ...corps,
          etat: corps.destination === "refus" ? "refuse" : "accepte",
          revision: 5,
        };
      else {
        fiche.profil = corps.profil;
        fiche.version++;
      }
    }
    if (attente) await attente;
    return Response.json(fiche);
  });
  vi.stubGlobal("fetch", serveur);
  const courrier = {
    compte: 3,
    lectures: { actualiserFils },
    redactions: { ecrireA },
  } as unknown as Courrier;
  const vue = render(() => <Page courrier={courrier} />);
  const bouton = (name: string) => vue.findByRole("button", { name });
  const cliquer = async (name: string) => {
    const b = await bouton(name);
    await waitFor(() => expect(b.matches(":disabled")).toBe(false));
    fireEvent.click(b);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { vue, serveur, fiche, fil, bouton, cliquer, ecrireA, actualiserFils };
}
afterEach(() => {
  lieu.hash = "#lea%40recette.test";
  lieu.state = { fil: "un", nom: "Léa" };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("filtre, pagine et ouvre les bons échanges puis prépare un mail pour cette adresse", async () => {
  const { vue, serveur, cliquer, ecrireA } = preparer();
  const lien = await vue.findByRole("link", { name: /Un projet \(2\)/ });
  expect(lien.getAttribute("href")).toBe("/fil/projet");
  await cliquer("Afficher les fils suivants");
  await vue.findByText("Autre");
  expect(serveur).toHaveBeenCalledWith(
    "/api/v1/people/threads?adresse=lea%40recette.test&sens=tous&avant=1704110400&fil=projet",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-Pli-Compte": "3" }),
    }),
  );
  fireEvent.change(vue.getByRole("combobox"), { target: { value: "a" } });
  await vue.findByText("Aucun fil visible avec ce filtre.");
  expect(vue.queryByText("Chargement des fils…")).toBeNull();
  await cliquer("Écrire");
  expect(ecrireA).toHaveBeenCalledWith(adresse, "Léa");
  expect(naviguer).toHaveBeenCalledWith("/ecrire/message", expect.anything());
});

it("applique le tri, le regroupement et le recyclage, sans changer l’adresse", async () => {
  const { vue, serveur, fiche, cliquer, bouton } = preparer();
  await cliquer("Choisir la destination");
  fireEvent.keyDown(document, { key: "Tab" });
  await cliquer("Flux");
  await cliquer("Dans le Flux");
  await cliquer("Regroupés");
  await waitFor(() => expect(fiche.profil.grouper).toBe(true));
  await cliquer("Dans le Flux");
  await cliquer("Refuser");
  await bouton("Expéditeur refusé");
  expect(
    serveur.mock.calls.some(
      ([, init]) =>
        init.body ===
        JSON.stringify({ adresse, revision: 5, destination: "refus" }),
    ),
  ).toBe(true);
  await cliquer("Régler le recyclage");
  await cliquer("90 jours");
  await cliquer("90 jours");
  await cliquer("Sans règle d’adresse");
  await bouton("Régler le recyclage");
  expect(
    serveur.mock.calls
      .filter(([url]) => url.endsWith("/recycling"))
      .map(([, init]) => JSON.parse(String(init.body))),
  ).toEqual([
    { genre: "adresse", cible: adresse, jours: 90 },
    { genre: "adresse", cible: adresse, jours: null },
  ]);
  await cliquer("Sans alerte");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(document.activeElement).toBe(await bouton("Sans alerte"));
  await cliquer("Sans alerte");
  fireEvent.pointerDown(vue.getByRole("heading", { level: 1 }));
  await waitFor(() => expect(vue.queryByText("Me prévenir")).toBeNull());
});

it("classe par étiquette, retrouve les autres fils puis retire le classement", async () => {
  const { vue, serveur, fiche, cliquer } = preparer();
  await cliquer("Classer sous…");
  await cliquer("Stage");
  await cliquer("Stage");
  const input = vue.getByLabelText("Nouvelle étiquette");
  fireEvent.input(input, { target: { value: "  " } });
  await cliquer("Enregistrer");
  expect(fiche.profil.etiquette).toBe("Stage");
  fireEvent.input(input, { target: { value: " Atelier " } });
  await cliquer("Enregistrer");
  await vue.findByText("Atelier");
  fireEvent.change(vue.getByRole("combobox"), {
    target: { value: "etiquette" },
  });
  await waitFor(() =>
    expect(serveur.mock.calls.at(-1)?.[0]).toContain("etiquette=Atelier"),
  );
  await cliquer("Atelier");
  await cliquer("Retirer l’étiquette");
  await waitFor(() => expect(fiche.profil.etiquette).toBe(""));
  await waitFor(() =>
    expect(serveur.mock.calls.at(-1)?.[0]).toContain("sens=tous"),
  );
});

it("change les coordonnées, masque les suggestions et garde la note privée à part", async () => {
  const { vue, cliquer, fiche, actualiserFils, ecrireA } = preparer();
  await cliquer("Modifier la fiche");
  fireEvent.input(vue.getByLabelText("Nom"), { target: { value: " Léa M. " } });
  fireEvent.input(vue.getByLabelText("Adresse pour écrire"), {
    target: { value: "pro@recette.test" },
  });
  fireEvent.input(vue.getByLabelText(/Autre adresse/), {
    target: { value: adresse },
  });
  await cliquer("Enregistrer les modifications");
  await vue.findByRole("heading", { name: "Léa M." });
  expect(fiche.profil.autre).toBe(adresse);
  expect(actualiserFils).toHaveBeenCalledWith(["un"]);
  await cliquer("Modifier la fiche");
  await cliquer("Masquer dans les suggestions");
  await waitFor(() => expect(fiche.profil.masquer).toBe(true));
  await cliquer("Ajouter une note");
  const zone = await vue.findByRole("textbox", { name: "Note privée" });
  zone.textContent = "Le printemps";
  Object.defineProperty(zone, "innerText", { value: zone.textContent });
  fireEvent.input(zone);
  await cliquer("Enregistrer la note");
  await vue.findByText("Le printemps");
  await cliquer("Modifier la note");
  await cliquer("Annuler");
  expect(fiche.profil.note).toContain("Le printemps");
  await cliquer("Modifier la note");
  await cliquer("Supprimer");
  await waitFor(() => expect(fiche.profil.note).toBe(""));
  await cliquer("Écrire");
  expect(ecrireA).toHaveBeenCalledWith("pro@recette.test", "Léa M.");
});

it("demande la permission uniquement à l’activation et confirme la désactivation", async () => {
  const { cliquer, vue, fiche, serveur } = preparer();
  const demande = vi
    .fn()
    .mockResolvedValueOnce("denied")
    .mockResolvedValueOnce("granted");
  vi.stubGlobal("Notification", { requestPermission: demande });
  await cliquer("Sans alerte");
  await cliquer("Me prévenir");
  await vue.findByRole("alert");
  expect(fiche.profil.notifier).toBe(false);
  await cliquer("Sans alerte");
  await cliquer("Me prévenir");
  await vue.findByText("Tu seras prévenu des nouveaux messages.");
  expect(fiche.profil.notifier).toBe(true);
  await cliquer("Alertes actives");
  await cliquer("Ne pas me prévenir");
  await vue.findByText("Les alertes sont désactivées.");
  expect(demande).toHaveBeenCalledTimes(2);
  expect(
    serveur.mock.calls.filter(([url]) => url.includes("/people/threads")),
  ).toHaveLength(1);
});

it.each(["#%zz", "#incorrect", ""])(
  "refuse un fragment incorrect sans appeler la messagerie (%s)",
  async (hash) => {
    lieu.hash = hash;
    const { vue, serveur } = preparer();
    await vue.findByRole("alert");
    expect(serveur).not.toHaveBeenCalled();
  },
);
it("refuse la réponse d’une autre boîte et propose de recharger sur conflit", async () => {
  const { cliquer, serveur, vue } = preparer();
  await cliquer("Modifier la fiche");
  serveur.mockResolvedValueOnce(Response.json({ compte: 4 }));
  await expect(
    personnes(3, adresse).ouvrir(new AbortController().signal),
  ).rejects.toThrow("Boîte inattendue");
  serveur.mockResolvedValueOnce(Response.json({}, { status: 409 }));
  await cliquer("Enregistrer les modifications");
  await vue.findByRole("alert");
  await cliquer("Recharger la fiche");
  await vue.findByRole("heading", { name: "Léa" });
});

it("recadre le portrait carré dans le navigateur, refuse les formats externes et libère la source", async () => {
  await expect(
    vignette(new File([], "x.svg", { type: "image/svg+xml" })),
  ).rejects.toThrow();
  const fermer = vi.fn();
  const fichier = new File([], "x.png", { type: "image/png" });
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValue({ width: 200, height: 100, close: fermer }),
  );
  const drawImage = vi.fn();
  const fillRect = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect,
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("jpeg");
  await expect(vignette(fichier)).resolves.toBe("jpeg");
  expect(drawImage).toHaveBeenCalledWith(
    expect.anything(),
    50,
    0,
    100,
    100,
    0,
    0,
    144,
    144,
  );
  expect(fillRect).toHaveBeenCalledWith(0, 0, 144, 144);
  expect(fermer).toHaveBeenCalled();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValue({ width: 100, height: 140, close: fermer }),
  );
  await expect(
    vignette(
      new File([new Uint8Array(5242880)], "limite.jpg", { type: "image/jpeg" }),
    ),
  ).resolves.toBe("jpeg");
  expect(drawImage).toHaveBeenLastCalledWith(
    expect.anything(),
    0,
    20,
    100,
    100,
    0,
    0,
    144,
    144,
  );
  await expect(
    vignette(
      new File([new Uint8Array(5242881)], "grand.jpg", { type: "image/jpeg" }),
    ),
  ).rejects.toThrow();
});

it("ouvre aussi une adresse sans nom depuis un lien direct sans fil", async () => {
  lieu.state = undefined;
  const { vue, cliquer, ecrireA, actualiserFils } = preparer(null);
  await vue.findByRole("heading", { name: adresse });
  await cliquer("Écrire");
  expect(ecrireA).toHaveBeenCalledWith(adresse, "");
  await cliquer("Modifier la fiche");
  await cliquer("Enregistrer les modifications");
  expect(actualiserFils).not.toHaveBeenCalled();
  await vue.findByText("Modifications enregistrées.");
  await cliquer("Sans alerte");
  vi.stubGlobal("Notification", undefined);
  await cliquer("Me prévenir");
  await vue.findByRole("alert");
});
it("une erreur de sauvegarde laisse la fiche récupérable même si le réseau coupe", async () => {
  const { cliquer, vue, serveur } = preparer();
  await cliquer("Modifier la fiche");
  serveur.mockResolvedValueOnce(Response.json({}, { status: 500 }));
  await cliquer("Enregistrer les modifications");
  await vue.findByText(/Enregistrement impossible/);
  serveur.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await cliquer("Recharger la fiche");
  await vue.findByText(/Impossible d’ouvrir cette fiche/);
  await cliquer("Recharger la fiche");
  expect(vue.queryByRole("alert")).toBeNull();
});
it("revient à la bonne fiche quand on détache l’adresse consultée", async () => {
  const { cliquer, fiche, serveur } = preparer();
  await cliquer("Modifier la fiche");
  serveur.mockResolvedValueOnce(
    Response.json({ ...fiche, adresse: "pro@recette.test" }),
  );
  await cliquer("Enregistrer les modifications");
  expect(naviguer).toHaveBeenCalledWith(
    "/correspondant?boite=3#pro%40recette.test",
    { replace: true },
  );
});
it("ne change pas de page à la fin d’un enregistrement si la fiche a été quittée", async () => {
  const { vue, cliquer, fiche, serveur, actualiserFils } = preparer();
  await cliquer("Modifier la fiche");
  let finir!: (r: Response) => void;
  serveur.mockReturnValueOnce(
    new Promise((resolve) => {
      finir = resolve;
    }),
  );
  await cliquer("Enregistrer les modifications");
  vue.unmount();
  finir(Response.json({ ...fiche, adresse: "pro@recette.test" }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(naviguer).not.toHaveBeenCalled();
  expect(actualiserFils).not.toHaveBeenCalled();
});

it("indique la décision actuelle, ses icônes et les options déjà actives", async () => {
  const { vue, serveur, bouton, cliquer, fiche } = preparer();
  const listes = () =>
    serveur.mock.calls.filter(([url]) => url.includes("/people/threads"))
      .length;
  const etat = (name: string, pressed: boolean) =>
    vue.findByRole("button", { name, pressed });
  const icone = async (texte: string) =>
    (await bouton(texte)).querySelector("svg path")?.getAttribute("d");
  await cliquer("Sans alerte");
  await etat("Ne pas me prévenir", true);
  await cliquer("Choisir la destination");
  await etat("Réception", false);
  await etat("Séparément", true);
  expect(await icone("Flux")).toBeTruthy();
  const onde = await icone("Flux");
  expect(await icone("Réception")).not.toBe(onde);
  await cliquer("Flux");
  expect(serveur.mock.calls.map(([, init]) => init.body)).toContain(
    JSON.stringify({ adresse, revision: 0, destination: "flux" }),
  );
  expect(listes()).toBe(2);
  expect(await icone("Dans le Flux")).toBe(onde);
  await cliquer("Dans le Flux");
  await etat("Flux", true);
  await cliquer("Regroupés");
  expect(listes()).toBe(2);
  await cliquer("Dans le Flux");
  await etat("Séparément", false);
  await cliquer("Séparément");
  expect(fiche.profil.grouper).toBe(false);
  await cliquer("Classer sous…");
  await etat("Stage", false);
  await cliquer("Stage");
  await cliquer("Stage");
  await etat("Stage", true);
  await cliquer("Régler le recyclage");
  await etat("Sans règle d’adresse", true);
  const avant = listes();
  await cliquer("30 jours");
  expect(listes()).toBe(avant + 1);
  await cliquer("30 jours");
  await etat("30 jours", true);
  await etat("90 jours", false);
});

it("affiche l’historique avant le profil, puis distingue le correspondant des autres auteurs", async () => {
  const pause = reponseRetenue<void>();
  const { vue, fil, serveur, bouton, cliquer } = preparer(
    "Céline",
    { nom: "Léa Martin", photo: "data:image/jpeg;base64,/9j/" },
    pause.promise,
  );
  const premier = await vue.findByRole("link", { name: /Un projet/ });
  expect(premier.textContent).toContain("Nom du message");
  expect((await bouton("Écrire")).matches(":disabled")).toBe(true);
  expect(premier.querySelector("time")?.getAttribute("datetime")).toBe(
    new Date(1704110400000).toISOString(),
  );
  expect(premier.querySelector("time")?.textContent).toBe(
    new Intl.DateTimeFormat("fr", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(1704110400000),
  );
  pause.resolve();
  await vue.findByRole("heading", { name: "Léa Martin" });
  expect(premier.textContent).toContain("Léa Martin");
  expect(premier.querySelector("img")?.getAttribute("src")).toContain(
    "image/jpeg",
  );
  expect(vue.container.querySelector("header img")).toBeTruthy();
  serveur.mockResolvedValueOnce(
    Response.json({
      compte: 3,
      fils: [
        {
          ...fil,
          id: "autre",
          nom: null,
          adresse: "tiers@recette.test",
          date: 30,
        },
      ],
      suite: true,
    }),
  );
  await cliquer("Afficher les fils suivants");
  const tiers = vue.getByRole("link", { name: /tiers@recette/ });
  expect(tiers.querySelector("img")).toBeNull();
  await cliquer("Afficher les fils suivants");
  expect(serveur.mock.calls.at(-1)?.[0]).toContain("avant=30&fil=autre");
  expect(vue.queryByText("Aucun fil visible avec ce filtre.")).toBeNull();
});

it("garde les échanges déjà reçus si la deuxième page échoue et oublie le résultat du filtre précédent", async () => {
  const { vue, serveur, cliquer } = preparer();
  const suite = "Afficher les fils suivants";
  await vue.findByRole("link", { name: /Un projet/ });
  serveur.mockResolvedValueOnce(Response.json({}, { status: 500 }));
  await cliquer(suite);
  await vue.findByText("Réessayer");
  expect(vue.queryByText(suite)).toBeNull();
  expect(vue.getByRole("link", { name: /Un projet/ })).toBeTruthy();
  await cliquer("Réessayer");
  expect(serveur.mock.calls.at(-1)?.[0]).toContain(
    "avant=1704110400&fil=projet",
  );
  await vue.findByText("Autre");
  const pause = reponseRetenue();
  serveur.mockReturnValueOnce(pause.promise);
  fireEvent.change(vue.getByRole("combobox"), { target: { value: "de" } });
  await vue.findByText("Chargement des fils…");
  expect(vue.queryByText("Autre")).toBeNull();
  expect(vue.queryByText("Aucun fil visible avec ce filtre.")).toBeNull();
  const signal = serveur.mock.calls.at(-1)?.[1].signal;
  fireEvent.change(vue.getByRole("combobox"), { target: { value: "a" } });
  await vue.findByText("Aucun fil visible avec ce filtre.");
  expect(signal?.aborted).toBe(true);
  pause.resolve(Response.json({}, { status: 500 }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(vue.queryByRole("alert")).toBeNull();
});

it("assainit la note sans perdre la mise en forme", async () => {
  const { vue } = preparer("Léa", {
    note: '<strong data-message="non">Projet</strong><img src=x onerror=alert()>',
  });
  const corps = await vue.findByText("Projet");
  expect(corps.tagName).toBe("STRONG");
  expect(corps.hasAttribute("data-message")).toBe(false);
  expect(corps.parentElement?.querySelector("img")).toBeNull();
});
it("une modification du portrait n’est enregistrable qu’après le recadrage", async () => {
  const { vue, cliquer, bouton, fiche } = preparer("Léa", {
    nom: "Léa Martin",
  });
  await cliquer("Modifier la fiche");
  expect((vue.getByLabelText("Nom") as HTMLInputElement).value).toBe(
    "Léa Martin",
  );
  expect(vue.getByRole("heading").textContent).toContain("Léa");
  expect(
    vue.container.querySelector("[role=img]")?.getAttribute("aria-label"),
  ).toBe("Léa Martin");
  const entree = vue.container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  const enregistrer = await bouton("Enregistrer les modifications");
  const choisir = (files: File[] | null) =>
    fireEvent.change(entree, { target: { files } });
  choisir(null);
  choisir([]);
  expect(vue.queryByRole("alert")).toBeNull();
  choisir([new File([], "x.svg", { type: "image/svg+xml" })]);
  await vue.findByRole("alert");
  const pause = reponseRetenue<ImageBitmap>();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(() => pause.promise),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const src = "data:image/jpeg;base64,/9j/";
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(src);
  choisir([new File([], "lea.png", { type: "image/png" })]);
  await waitFor(() => expect(enregistrer.matches(":disabled")).toBe(true));
  expect(vue.queryByRole("alert")).toBeNull();
  pause.resolve({
    width: 200,
    height: 200,
    close: vi.fn(),
  } as unknown as ImageBitmap);
  await bouton("Retirer la photo");
  expect(vue.container.querySelector("img")?.getAttribute("src")).toBe(src);
  expect(enregistrer.matches(":disabled")).toBe(false);
  await cliquer("Enregistrer les modifications");
  expect(fiche.profil.photo).toBe(src);
});

it("préserve l’adresse de retour complète et le nom du mail si le serveur ne connaît que l’adresse", async () => {
  const avant = location.href;
  history.replaceState(null, "", "/correspondant?boite=3#lea%40recette.test");
  try {
    const { vue, cliquer, ecrireA, serveur } = preparer(null);
    await vue.findByRole("button", { name: "Sans alerte" });
    expect(vue.getByRole("heading").textContent).toBe("Léa");
    await cliquer("Écrire");
    expect(ecrireA).toHaveBeenCalledWith(adresse, "Léa");
    expect(naviguer).toHaveBeenCalledWith("/ecrire/message", {
      state: { retour: "/correspondant?boite=3#lea%40recette.test" },
    });
    await cliquer("Modifier la fiche");
    expect(vue.getByRole("heading").textContent).toContain("Léa");
    const surPlace = reponseRetenue();
    serveur.mockReturnValueOnce(surPlace.promise);
    await cliquer("Enregistrer les modifications");
    expect(
      (
        await vue.findByRole("button", {
          name: "Enregistrer les modifications",
        })
      ).matches(":disabled"),
    ).toBe(true);
    surPlace.resolve(Response.json({}, { status: 500 }));
    await vue.findByRole("alert");
  } finally {
    history.replaceState(null, "", avant);
  }
});
