import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import { choisirAffichage } from "../i18n/dates";
import type { AccesLiens, Lien } from "../sync/liens";
import type { EntreeFichier } from "../sync/mes-fichiers";
import { InsererLien, insertionDuLien, LiensDuFichier } from "./Liens";

ouvrirLesDialogues();

const rapport: EntreeFichier = {
  id: "f1",
  genre: "fichier",
  nom: "rapport <final>.txt",
  version: 1,
  type: "text/plain",
  taille: 21,
  modifie: 0,
};

beforeEach(() => {
  choisirAffichage({ fuseau: "UTC", format: "24h" });
  // « Mes fichiers » ne contient que le rapport, à la racine.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        dossier: null,
        chemin: [],
        entrees: [rapport],
        espace: { utilise: 21, quota: 1000 },
      }),
    ),
  );
});
afterEach(() => {
  choisirAffichage({ format: "24h" });
  vi.unstubAllGlobals();
});

function acces(autres: Partial<AccesLiens> = {}): AccesLiens {
  return {
    creer: vi.fn(async (_fichier: string, jours: number) => ({
      id: "l1",
      chemin: `/p/${"a".repeat(64)}`,
      cree_a: Date.UTC(2027, 0, 1) / 1000,
      expire_a: Date.UTC(2027, 0, 1 + jours) / 1000,
    })),
    lister: vi.fn(async () => []),
    revoquer: vi.fn(async () => {}),
    ...autres,
  };
}

it("attend le corps de la rédaction avant de proposer un lien", () => {
  const vue = render(() => (
    <InsererLien inserer={() => undefined} acces={acces()} />
  ));
  const bouton = vue.getByRole("button", {
    name: "Insérer un lien de partage",
  }) as HTMLButtonElement;
  expect(bouton.disabled).toBe(true);
});

it("insère au curseur un lien de partage d’un fichier, avec son échéance et sa portée", async () => {
  const inserer = vi.fn();
  const liens = acces();
  const vue = render(() => (
    <InsererLien inserer={() => inserer} acces={liens} />
  ));
  fireEvent.click(
    vue.getByRole("button", { name: "Insérer un lien de partage" }),
  );
  const choix = await vue.findByRole("dialog", {
    name: "Insérer un lien de partage",
  });
  fireEvent.click(
    await within(choix).findByRole("button", { name: "rapport <final>.txt" }),
  );
  // La boîte de l’échéance remplace celle du choix, sous le même titre.
  const portee = await vue.findByText(
    "Toute personne qui a le lien pourra télécharger ce fichier, sans se connecter, jusqu’à l’échéance.",
  );
  const echeance = portee.closest("dialog") as HTMLElement;
  const duree = within(echeance).getByLabelText(
    "Durée de validité",
  ) as HTMLSelectElement;
  expect(duree.value).toBe("7");
  expect(Array.from(duree.options).map((o) => o.textContent)).toEqual([
    "1 jour",
    "7 jours",
    "30 jours",
    "90 jours",
  ]);
  fireEvent.change(duree, { target: { value: "30" } });
  fireEvent.click(
    within(echeance).getByRole("button", { name: "Insérer le lien" }),
  );
  await waitFor(() => expect(inserer).toHaveBeenCalledTimes(1));
  expect(liens.creer).toHaveBeenCalledWith("f1", 30);
  const url = `${window.location.origin}/p/${"a".repeat(64)}`;
  expect(inserer).toHaveBeenCalledWith(
    insertionDuLien("rapport <final>.txt", url, Date.UTC(2027, 0, 31) / 1000),
    false,
  );
  expect((await vue.findByRole("status")).textContent).toBe(
    "Lien de partage inséré : rapport <final>.txt. Toute personne qui a le lien peut le télécharger jusqu’au 31 janvier 2027.",
  );
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
});

it("écrit le lien inséré en HTML échappé et en texte", () => {
  choisirAffichage({ fuseau: "UTC", format: "24h" });
  const insertion = insertionDuLien(
    'a<b>&"c".txt',
    "https://pli.test/p/x?y=1&z=2",
    Date.UTC(2027, 0, 8) / 1000,
  );
  expect(insertion).toEqual({
    html: 'a&lt;b&gt;&amp;&quot;c&quot;.txt : <a href="https://pli.test/p/x?y=1&amp;z=2">https://pli.test/p/x?y=1&amp;z=2</a> (lien de partage, valable jusqu’au 8 janvier 2027)',
    texte:
      'a<b>&"c".txt : https://pli.test/p/x?y=1&z=2 (lien de partage, valable jusqu’au 8 janvier 2027)',
  });
});

it("dit qu’un lien n’a pas pu se créer, sans rien insérer", async () => {
  const inserer = vi.fn();
  let refuser: (raison: Error) => void = () => {};
  const liens = acces({
    creer: () =>
      new Promise((_, rejeter) => {
        refuser = rejeter;
      }),
  });
  const vue = render(() => (
    <InsererLien inserer={() => inserer} acces={liens} />
  ));
  fireEvent.click(
    vue.getByRole("button", { name: "Insérer un lien de partage" }),
  );
  fireEvent.click(
    await vue.findByRole("button", { name: "rapport <final>.txt" }),
  );
  const confirmer = (await vue.findByRole("button", {
    name: "Insérer le lien",
  })) as HTMLButtonElement;
  fireEvent.click(confirmer);
  // La création en cours désactive la confirmation.
  await waitFor(() => expect(confirmer.disabled).toBe(true));
  refuser(new Error("refus"));
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Le lien n’a pas pu se créer. Réessayez dans un instant.",
  );
  // Après le refus, on peut réessayer.
  expect(confirmer.disabled).toBe(false);
  expect(inserer).not.toHaveBeenCalled();
});

it("liste les liens valables d’un fichier, puis en révoque un", async () => {
  let actifs: Lien[] = [
    {
      id: "l1",
      cree_a: Date.UTC(2027, 0, 1) / 1000,
      expire_a: Date.UTC(2027, 0, 8) / 1000,
      revoque_a: null,
    },
  ];
  const liens = acces({
    lister: vi.fn(async () => actifs),
    revoquer: vi.fn(async () => {
      actifs = [];
    }),
  });
  const vue = render(() => (
    <LiensDuFichier fichier={rapport} fermer={vi.fn()} acces={liens} />
  ));
  const dialogue = within(
    await vue.findByRole("dialog", {
      name: "Liens de partage de rapport <final>.txt",
    }),
  );
  const liste = await dialogue.findByRole("list", { name: "Liens valables" });
  expect(within(liste).getByRole("listitem").textContent).toContain(
    "Créé le 1 janvier 2027, valable jusqu’au 8 janvier 2027",
  );
  fireEvent.click(within(liste).getByRole("button", { name: "Révoquer" }));
  await dialogue.findByText("Aucun lien valable pour ce fichier.");
  expect(liens.revoquer).toHaveBeenCalledWith("f1", "l1");
  expect(dialogue.getByRole("status").textContent).toBe(
    "Lien révoqué : il ne s’ouvre plus.",
  );
});

it("dit qu’une liste ou une révocation a échoué", async () => {
  const vue = render(() => (
    <LiensDuFichier
      fichier={rapport}
      fermer={vi.fn()}
      acces={acces({
        lister: async () => {
          throw new Error("panne");
        },
      })}
    />
  ));
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Les liens sont indisponibles. Réessayez dans un instant.",
  );
  vue.unmount();
  const autre = render(() => (
    <LiensDuFichier
      fichier={rapport}
      fermer={vi.fn()}
      acces={acces({
        lister: async () => [
          { id: "l1", cree_a: 1, expire_a: 2, revoque_a: null },
        ],
        revoquer: async () => {
          throw new Error("panne");
        },
      })}
    />
  ));
  fireEvent.click(await autre.findByRole("button", { name: "Révoquer" }));
  expect((await autre.findByRole("alert")).textContent).toBe(
    "Le lien n’a pas pu se révoquer. Réessayez dans un instant.",
  );
});
