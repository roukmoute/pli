import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import { reponseRetenue } from "../../tests/reponse-retenue";
import type { EntreeFichier } from "../sync/mes-fichiers";
import { ChoixMesFichiers, MesFichiers } from "./MesFichiers";

ouvrirLesDialogues();

type Rangee = EntreeFichier & { parent: string | null; octets?: Blob };

/** Faux serveur de « Mes fichiers » : il range les entrées et note chaque demande. */
function serveur(quota = 1000) {
  const entrees = new Map<string, Rangee>();
  const demandes: { methode: string; chemin: string; corps?: unknown }[] = [];
  let suivant = 0;
  let panne: Response | undefined;
  const refus = (statut: number, code: string, details = {}) =>
    Response.json({ code, message: code, ...details }, { status: statut });
  const utilise = () =>
    [...entrees.values()].reduce((somme, e) => somme + e.taille, 0);
  function contenu(dossier: string | null) {
    const chemin = [];
    for (let id = dossier; id; id = entrees.get(id)?.parent ?? null)
      chemin.unshift({ id, nom: entrees.get(id)?.nom });
    const enfants = [...entrees.values()]
      .filter((e) => e.parent === dossier)
      .sort((a, b) =>
        a.genre === b.genre
          ? a.nom.localeCompare(b.nom)
          : a.genre === "dossier"
            ? -1
            : 1,
      )
      .map(({ parent: _parent, octets: _octets, ...e }) => e);
    return {
      dossier,
      chemin,
      entrees: enfants,
      espace: { utilise: utilise(), quota },
    };
  }
  function ranger(
    nom: string,
    parent: string | null,
    genre: Rangee["genre"],
    octets?: Blob,
  ) {
    const id = `e${++suivant}`;
    const rangee: Rangee = {
      id,
      genre,
      nom,
      version: 1,
      taille: octets?.size ?? 0,
      modifie: 1_735_732_800,
      parent,
      ...(octets && {
        type: octets.type || "application/octet-stream",
        octets,
      }),
    };
    entrees.set(id, rangee);
    return rangee;
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (adresse: string, init?: RequestInit) => {
      const url = new URL(adresse, "http://pli.test");
      const methode = init?.method ?? "GET";
      const corps =
        typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
      demandes.push({ methode, chemin: url.pathname + url.search, corps });
      if (panne) return panne;
      const dossier = url.searchParams.get("dossier");
      const id = url.pathname.split("/")[4];
      if (url.pathname === "/api/v1/files" && methode === "GET")
        return dossier && !entrees.has(dossier)
          ? refus(404, "dossier_introuvable")
          : Response.json(contenu(dossier));
      if (url.pathname === "/api/v1/files" && methode === "POST") {
        const octets = init?.body as Blob;
        if (utilise() + octets.size > quota)
          return refus(507, "quota_depasse", {
            necessaire: octets.size,
            libre: quota - utilise(),
          });
        const nom = decodeURIComponent(
          new Headers(init?.headers).get("X-Pli-Nom") ?? "",
        );
        return Response.json(ranger(nom, dossier, "fichier", octets), {
          status: 201,
        });
      }
      if (url.pathname === "/api/v1/files/folders") {
        const { nom: brut, dossier: parent } = corps as {
          nom: string;
          dossier: string | null;
        };
        const nom = brut.trim();
        if (
          [...entrees.values()].some(
            (e) => e.parent === parent && e.nom === nom,
          )
        )
          return refus(409, "nom_pris");
        return Response.json(ranger(nom, parent, "dossier"), { status: 201 });
      }
      // Aucun lien de partage n’est encore créé.
      if (url.pathname.endsWith("/links") && methode === "GET")
        return Response.json([]);
      const rangee = entrees.get(id);
      if (!rangee) return refus(404, "fichier_introuvable");
      if (methode === "PATCH") {
        const changement = corps as {
          nom?: string;
          dossier?: string | null;
          version: number;
        };
        if (changement.version !== rangee.version)
          return refus(409, "version_perimee");
        if (changement.nom === "pris") return refus(409, "nom_pris");
        Object.assign(rangee, {
          ...(changement.nom !== undefined && { nom: changement.nom }),
          ...(changement.dossier !== undefined && {
            parent: changement.dossier,
          }),
          version: rangee.version + 1,
        });
        return Response.json(rangee);
      }
      if (methode === "DELETE") {
        entrees.delete(id);
        return new Response(null, { status: 204 });
      }
      return new Response(await rangee.octets?.arrayBuffer(), {
        headers: { "content-type": "application/octet-stream" },
      });
    }),
  );
  return {
    entrees,
    demandes,
    ranger,
    tomber: (reponse?: Response) => {
      panne = reponse;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("ouvre le PDF conservé à la demande et ferme son aperçu sans téléchargement", async () => {
  const faux = serveur();
  const pdf = new Blob(["%PDF-1.4\n%%EOF"], { type: "application/pdf" });
  faux.ranger("devis", null, "fichier", pdf);
  faux.ranger("copie.PDF", null, "fichier", new Blob(["%PDF-2.0\n%%EOF"]));
  faux.ranger("notes.txt", null, "fichier", new Blob(["notes"]));
  faux.ranger(
    "invalide.pdf",
    null,
    "fichier",
    new Blob(["<html>"], { type: "application/pdf" }),
  );
  const creer = vi.fn((_fichier: Blob) => "blob:lecture");
  const liberer = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: creer, revokeObjectURL: liberer }),
  );
  const vue = render(() => <MesFichiers />);
  await vue.findByText("devis");
  expect(faux.demandes).toHaveLength(1);
  expect(vue.queryByRole("button", { name: "Aperçu notes.txt" })).toBeNull();
  for (const nom of ["devis", "copie.PDF"]) {
    fireEvent.click(vue.getByRole("button", { name: `Aperçu ${nom}` }));
    const fenetre = await vue.findByRole("dialog", { name: nom });
    expect(
      within(fenetre).getByTitle(`Aperçu de ${nom}`).getAttribute("src"),
    ).toBe("blob:lecture");
    const lu = creer.mock.lastCall?.[0];
    expect(lu?.type).toBe("application/pdf");
    expect(lu?.size).toBe(pdf.size);
    fireEvent.click(
      within(fenetre).getByRole("button", { name: "Fermer l’aperçu" }),
    );
    await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  }
  expect(liberer).toHaveBeenCalledTimes(2);
  fireEvent.click(vue.getByRole("button", { name: "Aperçu invalide.pdf" }));
  expect((await vue.findByRole("alert")).textContent).toContain(
    "Impossible d’afficher ce PDF",
  );
  expect(creer).toHaveBeenCalledTimes(2);
});

it("suspend le bouton pendant la lecture du PDF et l’interrompt au départ", async () => {
  const faux = serveur();
  faux.ranger("devis.pdf", null, "fichier", new Blob());
  const vue = render(() => <MesFichiers />);
  const bouton = await vue.findByRole("button", { name: "Aperçu devis.pdf" });
  const attente = reponseRetenue<Response>();
  const appel = vi.fn((_url: string, _init?: RequestInit) => attente.promise);
  vi.stubGlobal("fetch", appel);
  expect(bouton.textContent).toBe("Aperçu");
  expect(bouton.hasAttribute("disabled")).toBe(false);
  fireEvent.click(bouton);
  await waitFor(() =>
    expect(bouton.textContent).toBe("Chargement de l’aperçu…"),
  );
  expect(bouton.hasAttribute("disabled")).toBe(true);
  const signal = appel.mock.lastCall?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  vue.unmount();
  expect(signal?.aborted).toBe(true);
  attente.resolve(new Response(null, { status: 404 }));
});

it("montre d’abord la dernière copie et permet de parcourir les dossiers dans la vue d’ensemble", async () => {
  const faux = serveur();
  faux.ranger("Factures", null, "dossier");
  const a = faux.ranger("a.pdf", null, "fichier", new Blob());
  const b = faux.ranger("b.pdf", null, "fichier", new Blob());
  b.modifie += 1;
  a.modifie += 2;
  const z = faux.ranger("z.pdf", null, "fichier", new Blob());
  z.modifie += 3;
  const vue = render(() => <MesFichiers apercu />);
  const liste = await vue.findByRole("list", { name: "Contenu du dossier" });
  expect(
    Array.from(liste.querySelectorAll("strong"), (n) => n.textContent),
  ).toEqual(["z.pdf", "a.pdf", "b.pdf"]);
  expect(vue.queryByRole("button", { name: /Renommer/ })).toBeNull();
  expect(vue.queryByRole("navigation")).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Factures" }));
  await vue.findByText("Ce dossier est vide.");
  fireEvent.click(vue.getByRole("button", { name: "Mes fichiers" }));
  await vue.findByRole("button", { name: "Aperçu z.pdf" });
});

it("montre l’espace, ouvre un dossier par son nom puis revient par le chemin", async () => {
  const faux = serveur();
  const factures = faux.ranger("Factures", null, "dossier");
  faux.ranger(
    "relevé.pdf",
    factures.id,
    "fichier",
    new Blob(["1234"], { type: "application/pdf" }),
  );
  faux.ranger("notes.txt", null, "fichier", new Blob(["123456"]));
  const vue = render(() => <MesFichiers />);
  const liste = await vue.findByRole("list", { name: "Contenu du dossier" });
  expect(
    within(liste)
      .getAllByRole("listitem")
      .map((l) => l.dataset.genre),
  ).toEqual(["dossier", "fichier"]);
  vue.getByText(/10 o utilisés sur 1000 o/);
  const jauge = vue.getByRole("meter", { name: "Espace utilisé" });
  expect([jauge.getAttribute("value"), jauge.getAttribute("max")]).toEqual([
    "10",
    "1000",
  ]);
  fireEvent.click(within(liste).getByRole("button", { name: "Factures" }));
  await vue.findByText("relevé.pdf");
  const chemin = vue.getByRole("navigation", { name: "Chemin du dossier" });
  expect(
    within(chemin)
      .getByRole("button", { name: "Factures" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(
    within(chemin)
      .getByRole("button", { name: "Mes fichiers" })
      .getAttribute("aria-current"),
  ).toBe(null);
  fireEvent.click(within(chemin).getByRole("button", { name: "Mes fichiers" }));
  await vue.findByText("notes.txt");
  expect(faux.demandes.map((d) => d.chemin)).toEqual([
    "/api/v1/files",
    `/api/v1/files?dossier=${factures.id}`,
    "/api/v1/files",
  ]);
});

it("importe des fichiers dans le dossier ouvert, crée un dossier et le dit", async () => {
  const faux = serveur();
  const vue = render(() => <MesFichiers />);
  await vue.findByText("Ce dossier est vide.");
  const choix = (await vue.findByLabelText(
    "Choisir les fichiers à importer",
  )) as HTMLInputElement;
  const fichiers = [
    new File(["abc"], "été.txt", { type: "text/plain" }),
    new File(["de"], "plan.pdf"),
  ];
  Object.defineProperty(choix, "files", {
    value: fichiers,
    configurable: true,
  });
  fireEvent.change(choix);
  await vue.findByText("plan.pdf");
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe("Importé : plan.pdf"),
  );
  const imports = faux.demandes.filter((d) => d.methode === "POST");
  expect(imports.map((d) => d.chemin)).toEqual([
    "/api/v1/files",
    "/api/v1/files",
  ]);
  expect([...faux.entrees.values()].map((e) => e.nom)).toEqual([
    "été.txt",
    "plan.pdf",
  ]);
  fireEvent.input(vue.getByLabelText("Nom du dossier"), {
    target: { value: " Archives " },
  });
  fireEvent.click(vue.getByRole("button", { name: "Nouveau dossier" }));
  await vue.findByRole("button", { name: "Archives" });
  expect(vue.getByRole("status").textContent).toBe("Dossier créé : Archives");
  expect(faux.demandes.at(-2)?.corps).toEqual({
    nom: " Archives ",
    dossier: null,
  });
  expect((vue.getByLabelText("Nom du dossier") as HTMLInputElement).value).toBe(
    "",
  );
  // Un nom déjà pris est refusé, et le formulaire le dit.
  fireEvent.input(vue.getByLabelText("Nom du dossier"), {
    target: { value: "Archives" },
  });
  fireEvent.click(vue.getByRole("button", { name: "Nouveau dossier" }));
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Ce dossier contient déjà une entrée de ce nom.",
  );
});

it("dit l’espace qui manque quand un import dépasse le quota", async () => {
  const faux = serveur(5);
  faux.ranger("ancien.txt", null, "fichier", new Blob(["123"]));
  const vue = render(() => <MesFichiers />);
  await vue.findByText("ancien.txt");
  const choix = (await vue.findByLabelText(
    "Choisir les fichiers à importer",
  )) as HTMLInputElement;
  Object.defineProperty(choix, "files", {
    value: [new File(["12345"], "gros.bin")],
    configurable: true,
  });
  fireEvent.change(choix);
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Espace insuffisant. Nécessaire : 5 o · libre : 2 o",
  );
  expect([...faux.entrees.values()].map((e) => e.nom)).toEqual(["ancien.txt"]);
});

it("renomme, déplace, télécharge puis supprime après confirmation", async () => {
  const faux = serveur();
  const archives = faux.ranger("Archives", null, "dossier");
  const fichier = faux.ranger(
    "devis.txt",
    null,
    "fichier",
    new Blob(["devis"]),
  );
  const ouvertures: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    ouvertures.push(this.download);
  });
  const vue = render(() => <MesFichiers />);
  fireEvent.click(
    await vue.findByRole("button", { name: "Télécharger devis.txt" }),
  );
  await waitFor(() => expect(ouvertures).toEqual(["devis.txt"]));
  fireEvent.click(vue.getByRole("button", { name: "Renommer devis.txt" }));
  const champ = (await vue.findByLabelText("Nouveau nom")) as HTMLInputElement;
  expect(champ.value).toBe("devis.txt");
  fireEvent.input(champ, { target: { value: "devis signé.txt" } });
  fireEvent.click(await vue.findByRole("button", { name: "Renommer" }));
  await vue.findByText("devis signé.txt");
  expect(vue.getByRole("status").textContent).toBe(
    "Renommé en devis signé.txt",
  );
  expect(faux.demandes.find((d) => d.methode === "PATCH")?.corps).toEqual({
    nom: "devis signé.txt",
    version: 1,
  });
  const deplacer = (await vue.findByLabelText(
    "Déplacer vers devis signé.txt",
  )) as HTMLSelectElement;
  expect([...deplacer.options].map((o) => o.textContent)).toEqual([
    "Déplacer vers",
    "Archives",
  ]);
  fireEvent.change(deplacer, { target: { value: archives.id } });
  await waitFor(() => expect(vue.queryByText("devis signé.txt")).toBeNull());
  expect(faux.entrees.get(fichier.id)?.parent).toBe(archives.id);
  // Dans le dossier, l’entrée peut remonter au dossier parent.
  fireEvent.click(vue.getByRole("button", { name: "Archives" }));
  const remonter = (await vue.findByLabelText(
    "Déplacer vers devis signé.txt",
  )) as HTMLSelectElement;
  expect([...remonter.options].map((o) => o.textContent)).toEqual([
    "Déplacer vers",
    "Dossier parent",
  ]);
  fireEvent.change(remonter, { target: { value: "parent" } });
  await vue.findByText("Ce dossier est vide.");
  expect(faux.entrees.get(fichier.id)?.parent).toBe(null);
  fireEvent.click(
    within(vue.getByRole("navigation")).getByRole("button", {
      name: "Mes fichiers",
    }),
  );
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer devis signé.txt" }),
  );
  fireEvent.click(await vue.findByRole("button", { name: "Annuler" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer devis signé.txt" }),
  );
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer définitivement" }),
  );
  await waitFor(() => expect(faux.entrees.has(fichier.id)).toBe(false));
  await waitFor(() =>
    expect(vue.getByRole("status").textContent).toBe(
      "Supprimé : devis signé.txt",
    ),
  );
});

it("relit le dossier après un refus et dit quand « Mes fichiers » est indisponible", async () => {
  const faux = serveur();
  faux.ranger("devis.txt", null, "fichier", new Blob(["devis"]));
  const vue = render(() => <MesFichiers />);
  fireEvent.click(
    await vue.findByRole("button", { name: "Renommer devis.txt" }),
  );
  fireEvent.input(await vue.findByLabelText("Nouveau nom"), {
    target: { value: "pris" },
  });
  fireEvent.click(await vue.findByRole("button", { name: "Renommer" }));
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Ce dossier contient déjà une entrée de ce nom.",
  );
  await waitFor(() =>
    expect(faux.demandes.filter((d) => d.methode === "GET")).toHaveLength(2),
  );
  faux.tomber(
    Response.json({ code: "panne", message: "Panne." }, { status: 503 }),
  );
  fireEvent.click(
    within(vue.getByRole("navigation")).getByRole("button", {
      name: "Mes fichiers",
    }),
  );
  fireEvent.click(await vue.findByRole("button", { name: "Annuler" }));
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer devis.txt" }),
  );
  fireEvent.click(
    await vue.findByRole("button", { name: "Supprimer définitivement" }),
  );
  await waitFor(() =>
    expect(vue.getAllByRole("alert").map((a) => a.textContent)).toContain(
      "« Mes fichiers » est indisponible. Réessayez dans un instant.",
    ),
  );
});

it("choisit un fichier à joindre en parcourant les dossiers", async () => {
  const faux = serveur();
  const factures = faux.ranger("Factures", null, "dossier");
  faux.ranger("relevé.pdf", factures.id, "fichier", new Blob(["1234"]));
  const choisir = vi.fn();
  const fermer = vi.fn();
  const vue = render(() => (
    <ChoixMesFichiers choisir={choisir} fermer={fermer} />
  ));
  const boite = await vue.findByRole("dialog", {
    name: "Joindre depuis Mes fichiers",
  });
  fireEvent.click(
    await within(boite).findByRole("button", { name: "Factures" }),
  );
  fireEvent.click(
    await within(boite).findByRole("button", { name: "relevé.pdf" }),
  );
  expect(choisir).toHaveBeenCalledWith(
    expect.objectContaining({ nom: "relevé.pdf", taille: 4 }),
  );
  fireEvent.click(within(boite).getByRole("button", { name: "Annuler" }));
  expect(fermer).toHaveBeenCalled();
});

it("dit « Mes fichiers » indisponible quand le dossier ne se lit pas", async () => {
  const faux = serveur();
  faux.tomber(
    Response.json({ code: "panne", message: "Panne." }, { status: 503 }),
  );
  const vue = render(() => <MesFichiers />);
  expect((await vue.findByRole("alert")).textContent).toBe(
    "« Mes fichiers » est indisponible. Réessayez dans un instant.",
  );
  expect(vue.queryByText("Ce dossier est vide.")).toBeNull();
});

it("garde ouvert le formulaire d’un renommage refusé", async () => {
  const faux = serveur();
  faux.ranger("devis.txt", null, "fichier", new Blob(["devis"]));
  const vue = render(() => <MesFichiers />);
  fireEvent.click(
    await vue.findByRole("button", { name: "Renommer devis.txt" }),
  );
  fireEvent.input(await vue.findByLabelText("Nouveau nom"), {
    target: { value: "pris" },
  });
  fireEvent.click(vue.getByRole("button", { name: "Renommer" }));
  await vue.findByRole("alert");
  await waitFor(() =>
    expect(faux.demandes.filter((d) => d.methode === "GET")).toHaveLength(2),
  );
  // Le refus se lit après la relecture du dossier : on laisse finir l’action.
  await new Promise((fin) => setTimeout(fin));
  await new Promise((fin) => setTimeout(fin));
  expect(vue.getByLabelText("Nouveau nom")).toBeTruthy();
});

it("remonte d’un dossier imbriqué vers son dossier parent", async () => {
  const faux = serveur();
  const archives = faux.ranger("Archives", null, "dossier");
  const annee = faux.ranger("2024", archives.id, "dossier");
  const devis = faux.ranger("devis.txt", annee.id, "fichier", new Blob(["d"]));
  const vue = render(() => <MesFichiers />);
  fireEvent.click(await vue.findByRole("button", { name: "Archives" }));
  fireEvent.click(await vue.findByRole("button", { name: "2024" }));
  fireEvent.change(await vue.findByLabelText("Déplacer vers devis.txt"), {
    target: { value: "parent" },
  });
  await vue.findByText("Ce dossier est vide.");
  expect(faux.entrees.get(devis.id)?.parent).toBe(archives.id);
});

it("ouvre puis ferme les liens de partage d’un fichier", async () => {
  const faux = serveur();
  faux.ranger("rapport.txt", null, "fichier", new Blob(["123"]));
  const vue = render(() => <MesFichiers />);
  fireEvent.click(
    await vue.findByRole("button", { name: "Liens de partage rapport.txt" }),
  );
  const dialogue = await vue.findByRole("dialog", {
    name: "Liens de partage de rapport.txt",
  });
  fireEvent.click(within(dialogue).getByRole("button", { name: "Fermer" }));
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
});

it("date chaque fichier de sa dernière modification", async () => {
  const faux = serveur();
  faux.ranger("notes.txt", null, "fichier", new Blob(["123"]));
  const vue = render(() => <MesFichiers />);
  // Le 1er janvier 2025 à midi UTC, qui tombe le 2 à Kiritimati : le jour se lit dans le
  // fuseau des tests.
  const modifie = new Date(Date.UTC(2025, 0, 1, 12));
  const jour = new Intl.DateTimeFormat("fr", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(modifie);
  const date = await vue.findByText(jour);
  expect(date.closest("time")?.getAttribute("datetime")).toBe(
    modifie.toISOString(),
  );
});

it("dit un dossier vide et ne donne que la taille des fichiers, dans le choix à joindre", async () => {
  const faux = serveur();
  faux.ranger("Vide", null, "dossier");
  faux.ranger("relevé.pdf", null, "fichier", new Blob(["1234"]));
  const vue = render(() => (
    <ChoixMesFichiers choisir={vi.fn()} fermer={vi.fn()} />
  ));
  const boite = await vue.findByRole("dialog", {
    name: "Joindre depuis Mes fichiers",
  });
  const liste = await within(boite).findByRole("list", {
    name: "Contenu du dossier",
  });
  expect(
    within(liste)
      .getAllByRole("listitem")
      .map((l) => l.textContent),
  ).toEqual(["Vide", "relevé.pdf4 o"]);
  fireEvent.click(within(liste).getByRole("button", { name: "Vide" }));
  await within(boite).findByText("Ce dossier est vide.");
});
