import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import { formateur } from "../i18n/dates";
import { ApiError } from "../sync/api";
import {
  type AccesKdrive,
  creerKdrive,
  type ElementKdrive,
  type EtatKdrive,
  type PageKdrive,
} from "../sync/kdrive";
import { ChoixKdrive, messageKdrive, ReglagesKdrive } from "./Kdrive";

ouvrirLesDialogues();

const dossier = (id: number, nom: string): ElementKdrive => ({
  id,
  nom,
  dossier: true,
  taille: null,
  media: null,
  signale: false,
});
const fichier = (id: number, nom: string, signale = false): ElementKdrive => ({
  id,
  nom,
  dossier: false,
  taille: 2048,
  media: "application/pdf",
  signale,
});

function acces(parcourir: AccesKdrive["parcourir"]): AccesKdrive {
  return {
    lire: vi.fn(),
    lier: vi.fn(),
    delier: vi.fn(),
    parcourir: vi.fn(parcourir),
  };
}

const arbre: Record<number, ElementKdrive[]> = {
  1: [dossier(2, "Documents"), dossier(3, "Archives")],
  2: [
    fichier(5, "devis.pdf"),
    fichier(6, "outil.exe", true),
    { ...fichier(7, "sans-taille.txt"), taille: null },
  ],
  3: [],
};

it("parcourt les dossiers du kDrive et choisit un fichier", async () => {
  const choisir = vi.fn();
  const kdrive = acces(async (id, curseur) =>
    id === 1 && !curseur
      ? { elements: arbre[1], suite: "p2" }
      : id === 1
        ? { elements: [fichier(4, "notes.txt")], suite: null }
        : { elements: arbre[id], suite: null },
  );
  const vue = render(() => (
    <ChoixKdrive acces={kdrive} choisir={choisir} fermer={vi.fn()} />
  ));
  const dialogue = within(
    await vue.findByRole("dialog", { name: "Joindre depuis kDrive" }),
  );
  await dialogue.findByRole("button", { name: "Dossier Documents" });
  // La suite de la racine s’ajoute à la page déjà montrée.
  fireEvent.click(dialogue.getByRole("button", { name: "Afficher la suite" }));
  await dialogue.findByRole("button", { name: "notes.txt" });
  expect(kdrive.parcourir).toHaveBeenLastCalledWith(1, "p2");
  const entrees = () =>
    within(dialogue.getByRole("list", { name: "Contenu du dossier kDrive" }));
  expect(entrees().getAllByRole("listitem")).toHaveLength(3);
  expect(
    dialogue.queryByRole("button", { name: "Afficher la suite" }),
  ).toBeNull();
  fireEvent.click(dialogue.getByRole("button", { name: "Dossier Documents" }));
  const devis = await dialogue.findByRole("button", { name: "devis.pdf" });
  expect(dialogue.getAllByText("2 ko")).toHaveLength(1);
  // Sans taille connue, le fichier en annonce zéro.
  expect(dialogue.getByText("0 o")).toBeTruthy();
  // Un fichier signalé ne se choisit pas.
  const outil = dialogue.getByRole("button", {
    name: "outil.exe",
  }) as HTMLButtonElement;
  expect(outil.disabled).toBe(true);
  expect(dialogue.getByText("signalé par l’antivirus")).toBeTruthy();
  const chemin = within(
    dialogue.getByRole("navigation", { name: "Chemin dans kDrive" }),
  );
  expect(chemin.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "kDrive",
    "Documents",
  ]);
  expect(
    chemin
      .getByRole("button", { name: "Documents" })
      .getAttribute("aria-current"),
  ).toBe("page");
  fireEvent.click(devis);
  expect(choisir).toHaveBeenCalledWith(arbre[2][0]);
  // Le chemin ramène à la racine, puis mène à un dossier vide.
  fireEvent.click(chemin.getByRole("button", { name: "kDrive" }));
  fireEvent.click(
    await dialogue.findByRole("button", { name: "Dossier Archives" }),
  );
  await dialogue.findByText("Ce dossier est vide.");
});

it("annonce la lecture, puis un dossier vide, sans les confondre", async () => {
  const attentes: ((page: PageKdrive) => void)[] = [];
  const kdrive = acces(
    () => new Promise<PageKdrive>((rendre) => attentes.push(rendre)),
  );
  const vue = render(() => (
    <ChoixKdrive acces={kdrive} choisir={vi.fn()} fermer={vi.fn()} />
  ));
  const dialogue = within(
    await vue.findByRole("dialog", { name: "Joindre depuis kDrive" }),
  );
  const lecture = () => dialogue.queryByRole("status");
  const vide = () => dialogue.queryByText("Ce dossier est vide.");
  const servir = async (page: PageKdrive) => {
    await waitFor(() => expect(attentes).toHaveLength(1));
    attentes.shift()?.(page);
  };
  // Avant la première page : la lecture, pas encore le dossier vide.
  await waitFor(() =>
    expect(lecture()?.textContent).toBe("Lecture de kDrive…"),
  );
  expect(vide()).toBeNull();
  await servir({ elements: arbre[1], suite: "p2" });
  await dialogue.findByRole("button", { name: "Dossier Documents" });
  expect(lecture()).toBeNull();
  expect(vide()).toBeNull();
  // La suite se lit sous la page déjà montrée, sans annonce.
  fireEvent.click(dialogue.getByRole("button", { name: "Afficher la suite" }));
  await waitFor(() => expect(attentes).toHaveLength(1));
  expect(lecture()).toBeNull();
  await servir({ elements: [], suite: null });
  // Un dossier vide le dit une fois lu.
  fireEvent.click(dialogue.getByRole("button", { name: "Dossier Archives" }));
  await servir({ elements: [], suite: null });
  await waitFor(() => expect(vide()).not.toBeNull());
  expect(lecture()).toBeNull();
});

it("dit qu’un accès révoqué ou un service en panne empêche de choisir", async () => {
  for (const [erreur, message] of [
    [
      new ApiError(409, "acces_revoque", "Révoqué."),
      "L’accès à ce kDrive est révoqué : liez-le de nouveau dans les Réglages.",
    ],
    [
      new ApiError(502, "service_indisponible", "Panne."),
      "kDrive ne répond pas : réessayez dans un instant.",
    ],
    [
      new TypeError("réseau coupé"),
      "kDrive ne répond pas : réessayez dans un instant.",
    ],
  ] as const) {
    const vue = render(() => (
      <ChoixKdrive
        acces={acces(async () => {
          throw erreur;
        })}
        choisir={vi.fn()}
        fermer={vi.fn()}
      />
    ));
    expect((await vue.findByRole("alert")).textContent).toBe(message);
    expect(
      vue.queryByRole("list", { name: "Contenu du dossier kDrive" }),
    ).toBeNull();
    vue.unmount();
  }
});

it("nomme chaque refus de kDrive", () => {
  for (const [code, message] of [
    [
      "introuvable",
      "Infomaniak ne trouve pas ce kDrive, ce dossier ou ce fichier.",
    ],
    ["integration_desactivee", "L’administration a désactivé kDrive."],
    [
      "kdrive_non_lie",
      "Aucun kDrive n’est lié à cette boîte : liez-en un dans les Réglages.",
    ],
    ["requete_invalide", "Jeton ou identifiant de kDrive invalide."],
    ["autre", "kDrive ne répond pas : réessayez dans un instant."],
  ]) {
    expect(messageKdrive(new ApiError(409, code, "x"))).toBe(message);
  }
});

const sansLiaison: EtatKdrive = { active: true, liaison: null };
const lie = (
  etat: "pret" | "revoque" | "introuvable" | "indisponible",
): EtatKdrive => ({
  active: true,
  liaison: {
    drive: 777,
    nom: "kDrive de la recette",
    lie_a: 1_800_000_000,
    etat,
  },
});

function reglages(
  lire: () => Promise<EtatKdrive>,
  autres: Partial<AccesKdrive> = {},
) {
  const acces: AccesKdrive = {
    lire: vi.fn(lire),
    lier: vi.fn(async () => lie("pret")),
    delier: vi.fn(async () => sansLiaison),
    parcourir: vi.fn(),
    ...autres,
  };
  const kdrive = creerKdrive(acces);
  const vue = render(() => <ReglagesKdrive kdrive={kdrive} />);
  return { vue, acces };
}

it("lie un kDrive, puis montre le kDrive lié, les autorisations et l’accès", async () => {
  const { vue, acces } = reglages(async () => sansLiaison);
  const formulaire = await vue.findByRole("form", { name: "Lier ce kDrive" });
  fireEvent.input(within(formulaire).getByLabelText("Jeton d’API kDrive"), {
    target: { value: "  jeton-kdrive  " },
  });
  fireEvent.input(within(formulaire).getByLabelText("Identifiant du kDrive"), {
    target: { value: "777" },
  });
  fireEvent.click(
    within(formulaire).getByRole("button", { name: "Lier ce kDrive" }),
  );
  expect(acces.lier).toHaveBeenCalledWith("jeton-kdrive", 777);
  const nom = await vue.findByText("kDrive de la recette");
  const jour = formateur({ dateStyle: "long" })().format(
    new Date(1_800_000_000 * 1000),
  );
  expect(nom.parentElement?.textContent).toContain(`(n° 777), le ${jour}.`);
  expect(
    vue.getByText(
      "Autorisations accordées : parcourir les dossiers et télécharger les fichiers de ce kDrive.",
    ),
  ).toBeTruthy();
  expect(vue.getByText("Infomaniak accorde l’accès à ce kDrive.")).toBeTruthy();
  expect(vue.queryByRole("form")).toBeNull();
  expect(vue.queryByRole("alert")).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Délier ce kDrive" }));
  expect(acces.delier).toHaveBeenCalledTimes(1);
  await vue.findByRole("form", { name: "Lier ce kDrive" });
});

it("désactive sa commande le temps d’une liaison", async () => {
  let repondre: (etat: EtatKdrive) => void = () => {};
  const { vue } = reglages(async () => sansLiaison, {
    lier: vi.fn(
      () =>
        new Promise<EtatKdrive>((rendre) => {
          repondre = rendre;
        }),
    ),
  });
  const formulaire = await vue.findByRole("form", { name: "Lier ce kDrive" });
  fireEvent.input(within(formulaire).getByLabelText("Jeton d’API kDrive"), {
    target: { value: "jeton-kdrive" },
  });
  fireEvent.input(within(formulaire).getByLabelText("Identifiant du kDrive"), {
    target: { value: "777" },
  });
  const lier = within(formulaire).getByRole("button", {
    name: "Lier ce kDrive",
  }) as HTMLButtonElement;
  fireEvent.click(lier);
  await waitFor(() => expect(lier.disabled).toBe(true));
  repondre(lie("pret"));
  await vue.findByText("kDrive de la recette");
  expect(
    (vue.getByRole("button", { name: "Délier ce kDrive" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

it("après une révocation, le dit et propose de lier de nouveau", async () => {
  for (const [etat, texte] of [
    [
      "revoque",
      "Infomaniak a révoqué l’accès à ce kDrive : liez-le de nouveau pour en joindre des fichiers.",
    ],
    ["introuvable", "Infomaniak ne trouve plus ce kDrive."],
    ["indisponible", "kDrive ne répond pas pour l’instant."],
  ] as const) {
    const { vue } = reglages(async () => lie(etat));
    expect((await vue.findByRole("alert")).textContent).toBe(texte);
    const formulaire = vue.getByRole("form", { name: "Lier ce kDrive" });
    expect(
      (
        within(formulaire).getByLabelText(
          "Identifiant du kDrive",
        ) as HTMLInputElement
      ).value,
    ).toBe("777");
    vue.unmount();
  }
});

it("dit un refus de liaison, et une panne de lecture", async () => {
  const { vue } = reglages(async () => sansLiaison, {
    lier: async () => {
      throw new ApiError(409, "acces_revoque", "Refus.");
    },
  });
  const formulaire = await vue.findByRole("form", { name: "Lier ce kDrive" });
  fireEvent.input(within(formulaire).getByLabelText("Jeton d’API kDrive"), {
    target: { value: "jeton" },
  });
  fireEvent.input(within(formulaire).getByLabelText("Identifiant du kDrive"), {
    target: { value: "1" },
  });
  fireEvent.click(
    within(formulaire).getByRole("button", { name: "Lier ce kDrive" }),
  );
  expect((await vue.findByRole("alert")).textContent).toBe(
    "L’accès à ce kDrive est révoqué : liez-le de nouveau dans les Réglages.",
  );
  vue.unmount();
  const panne = reglages(async () => {
    throw new TypeError("réseau coupé");
  });
  expect((await panne.vue.findByRole("alert")).textContent).toBe(
    "kDrive est indisponible. Réessayez dans un instant.",
  );
});

it("ne montre rien quand l’administration a désactivé kDrive", async () => {
  const { vue, acces } = reglages(async () => ({
    active: false,
    liaison: null,
  }));
  await waitFor(() => expect(acces.lire).toHaveBeenCalled());
  await waitFor(() => expect(vue.queryByRole("status")).toBeNull());
  expect(vue.container.textContent).toBe("");
});
