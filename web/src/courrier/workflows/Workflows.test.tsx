import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  creerWorkflows,
  type Suivi,
  type Workflow,
  Workflows,
} from "../../sync/workflows";
import { Panneau, Saisie } from "./Commandes";
import Page from "./Page";
import { AjouterAuWorkflow, ChoixWorkflow, Pastilles, SuiviFil } from "./Suivi";

const { nav, params } = vi.hoisted(() => ({
  nav: vi.fn(),
  params: {} as { id?: string },
}));
vi.mock("@solidjs/router", () => ({
  useNavigate: () => nav,
  useParams: () => params,
}));
const alice = { id: 1, adresse: "alice@recette.test", libelle: "Perso" };
const bob = { id: 8, adresse: "bob@recette.test", libelle: "Atelier" };
const achat: Workflow = {
  id: 12,
  nom: "Achat",
  etapes: [
    { id: 25, nom: "", fils: [] },
    { id: 26, nom: "Réglé", fils: ["un"] },
  ],
};
const devis = { ...achat, id: 18, nom: "Devis" };
const fiche = { fil: "un", objet: "Chaise", nombre: 2, nom: "Louis" };

beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal)
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
  if (!HTMLDialogElement.prototype.close)
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete params.id;
});

function monter(
  options: {
    id?: string;
    boites?: (typeof alice)[];
    fils?: string[];
    unifie?: boolean;
    vide?: boolean;
    unique?: boolean;
    indisponible?: boolean;
    panneCartes?: boolean;
  } = {},
) {
  params.id = options.id;
  const confirmer = vi.fn();
  const terminer = vi.fn();
  const ecriture = vi.fn();
  const requetes = vi.fn(async (url: string, init: RequestInit) => {
    const compte = Number(
      (init.headers as Record<string, string>)["X-Pli-Compte"],
    );
    if (init.method === "POST") {
      const geste = JSON.parse(String(init.body));
      ecriture(compte, geste);
      if (geste.action === "creer") {
        return Response.json([
          achat,
          devis,
          {
            id: 20,
            nom: geste.nom,
            etapes: [{ id: 30, nom: "", fils: geste.fils ?? [] }],
          },
        ]);
      }
      return Response.json([achat, devis]);
    }
    if (options.indisponible) return Response.json({}, { status: 409 });
    if (url.endsWith("/12")) {
      if (options.panneCartes) return Response.json({}, { status: 409 });
      return Response.json([options.unique ? { ...fiche, nombre: 1 } : fiche]);
    }
    if (options.unique)
      return Response.json([{ ...achat, etapes: [achat.etapes[1]] }]);
    return Response.json(options.vide ? [] : [compte === 8 ? devis : achat]);
  });
  vi.stubGlobal("fetch", requetes);
  let suivi!: Suivi;
  const vue = render(() => {
    suivi = creerWorkflows(
      alice,
      () => options.boites ?? [alice],
      () => confirmer,
    );
    return (
      <Workflows value={suivi}>
        {options.fils ? (
          <>
            <Pastilles fil="8:un" reunie />
            <Pastilles fil="un" reunie={false} />
            <SuiviFil fil="un" />
            <AjouterAuWorkflow
              fils={() => options.fils ?? []}
              reunie={options.unifie}
              terminer={terminer}
            />
            <AjouterAuWorkflow fils={() => ["un"]} />
            <ChoixWorkflow suivi={suivi} />
          </>
        ) : (
          <Page conserver={() => Promise.resolve(undefined)} />
        )}
      </Workflows>
    );
  });
  const bouton = (name: string) =>
    vue.getByRole("button", { name }) as HTMLButtonElement;
  const cliquer = (name: string) => {
    fireEvent.click(bouton(name));
    flush();
  };
  function valider(nom: string) {
    fireEvent.input(vue.getByRole("textbox"), { target: { value: nom } });
    flush();
    cliquer("Enregistrer");
  }
  return {
    ...vue,
    cliquer,
    bouton,
    valider,
    ecriture,
    requetes,
    confirmer,
    terminer,
    suivi,
  };
}

it("groupe par boîte, choisit la bonne adresse et ouvre le workflow créé", async () => {
  const v = monter({ boites: [alice, bob] });
  await v.findByText("Atelier");
  v.getByText("Perso");
  expect(v.getAllByText("Sans titre → Réglé")).toHaveLength(2);
  v.cliquer("Créer un workflow");
  expect(v.bouton("Enregistrer").disabled).toBe(true);
  const boite = v.getByRole("combobox") as HTMLSelectElement;
  expect(boite.selectedIndex).toBe(0);
  fireEvent.change(boite, { target: { value: "8" } });
  v.valider("  Chaises  ");
  await waitFor(() => expect(nav).toHaveBeenCalledWith("/workflows/20"));
  expect(v.ecriture).toHaveBeenCalledWith(8, {
    action: "creer",
    nom: "Chaises",
  });
});

it("propose la première création directement sur la boîte unique", async () => {
  const v = monter({ vide: true });
  await v.findByText("suivre leur progression");
  v.cliquer("Créer un workflow");
  expect(v.queryByRole("combobox")).toBeNull();
  v.valider("Dossiers");
  await waitFor(() =>
    expect(v.ecriture).toHaveBeenCalledWith(1, {
      action: "creer",
      nom: "Dossiers",
    }),
  );
});

it("demande confirmation depuis la liste et permet de renoncer", async () => {
  const v = monter();
  await v.findByText("Perso");
  v.cliquer("Supprimer ce workflow · Achat");
  v.cliquer("Annuler");
  expect(v.ecriture).not.toHaveBeenCalled();
  v.cliquer("Supprimer ce workflow · Achat");
  v.cliquer("Supprimer ce workflow");
  await waitFor(() =>
    expect(v.ecriture).toHaveBeenCalledWith(1, {
      action: "supprimer",
      workflow: 12,
    }),
  );
});

it("ajoute une sélection réunie à sa boîte sans faire régresser les fils déjà classés", async () => {
  const v = monter({
    boites: [alice, bob],
    unifie: true,
    fils: ["8:un", "8:deux"],
  });
  await v.findByText("Devis");
  v.cliquer("Workflow");
  const panneau = within(v.getByRole("dialog"));
  panneau.getByText(bob.adresse);
  expect(panneau.queryByText("Achat")).toBeNull();
  fireEvent.click(panneau.getByText("Devis"));
  await waitFor(() => expect(v.terminer).toHaveBeenCalledOnce());
  expect(v.ecriture).toHaveBeenCalledWith(8, {
    action: "classer",
    etape: 25,
    fils: ["deux"],
  });
});

it("refuse un lot mixte et crée depuis le fil un second workflow de la boîte active", async () => {
  const v = monter({
    boites: [alice, bob],
    unifie: true,
    fils: ["1:un", "8:deux"],
  });
  await v.findByText("Devis");
  expect(v.bouton("Workflow").disabled).toBe(true);
  v.cliquer("Ajouter le fil à un workflow");
  const panneau = within(v.getByRole("dialog"));
  expect((panneau.getByText("Achat") as HTMLButtonElement).disabled).toBe(true);
  v.valider("Suivi");
  await waitFor(() =>
    expect(v.ecriture).toHaveBeenCalledWith(1, {
      action: "creer",
      nom: "Suivi",
      fils: ["un"],
    }),
  );
});

it("permet depuis la pastille de changer d’étape ou de se retirer", async () => {
  const v = monter({ fils: ["un"] });
  const lien = await v.findByRole("link", { name: "Achat" });
  expect(lien.getAttribute("href")).toBe("/workflows/12");
  const select = v.getByRole("combobox") as HTMLSelectElement;
  expect(select.value).toBe("26");
  fireEvent.change(select, { target: { value: "25" } });
  await waitFor(() =>
    expect(v.confirmer).toHaveBeenCalledWith({ avis: "workflowMoved" }),
  );
  expect(v.ecriture).toHaveBeenCalledWith(1, {
    action: "classer",
    fils: ["un"],
    etape: 25,
  });
  fireEvent.change(select, { target: { value: "" } });
  await waitFor(() =>
    expect(v.ecriture).toHaveBeenCalledWith(1, {
      action: "retirer",
      fil: "un",
      workflow: 12,
    }),
  );
});

it("ouvre le fil complet, glisse sa carte uniquement entre colonnes de ce tableau", async () => {
  const v = monter({ id: "12" });
  const carte = await v.findByRole("article");
  v.getByText("2 messages");
  expect(v.queryByText(/Ouvrez un fil/)).toBeNull();
  expect(v.bouton("Options du workflow").textContent).toContain("Options");
  v.getByRole("img", { name: "Louis" });
  fireEvent.click(v.getByText("Chaise"));
  expect(nav).toHaveBeenCalledWith("/fil/un", {
    state: { retour: "/workflows/12" },
  });
  const source = v.getByRole("region", { name: "Réglé" });
  const but = v.getByRole("region", { name: "Sans titre" });
  fireEvent.drop(but);
  fireEvent.dragStart(carte);
  fireEvent.dragOver(source);
  flush();
  expect(source.hasAttribute("data-sur")).toBe(false);
  fireEvent.drop(source);
  fireEvent.dragStart(carte);
  fireEvent.dragOver(but);
  flush();
  expect(but.hasAttribute("data-sur")).toBe(true);
  expect(v.ecriture).not.toHaveBeenCalled();
  fireEvent.drop(but);
  await waitFor(() =>
    expect(v.ecriture).toHaveBeenCalledWith(1, {
      action: "classer",
      etape: 25,
      fils: ["un"],
    }),
  );
  expect(but.hasAttribute("data-sur")).toBe(false);
});

it.each([
  [
    "Options · Réglé",
    "Modifier cette étape",
    { action: "renommer_etape", etape: 26, nom: "Payé" },
  ],
  [
    "Options du workflow",
    "Renommer ce workflow",
    { action: "renommer", workflow: 12, nom: "Payé" },
  ],
  [
    "Ajouter une étape",
    "",
    { action: "ajouter_etape", workflow: 12, nom: "Payé" },
  ],
] as const)("nomme par la commande %s", async (commande, choix, attendu) => {
  const v = monter({ id: "12" });
  await v.findByRole("article");
  v.cliquer(commande);
  if (choix) v.cliquer(choix);
  v.valider("Payé");
  await waitFor(() =>
    expect(v.confirmer).toHaveBeenCalledWith({
      avis:
        commande === "Options du workflow"
          ? "workflowRenamed"
          : "workflowStageSaved",
    }),
  );
  await waitFor(() => expect(v.ecriture).toHaveBeenCalledWith(1, attendu));
});
it.each([
  [
    "Options · Réglé",
    "Supprimer cette étape",
    { action: "supprimer_etape", etape: 26 },
  ],
  [
    "Options du workflow",
    "Supprimer ce workflow",
    { action: "supprimer", workflow: 12 },
  ],
] as const)(
  "confirme la suppression par %s",
  async (commande, choix, attendu) => {
    const v = monter({ id: "12" });
    await v.findByRole("article");
    v.cliquer(commande);
    v.cliquer(choix);
    v.cliquer("Annuler");
    expect(v.queryByRole("dialog")).toBeNull();
    expect(v.ecriture).not.toHaveBeenCalled();
    v.cliquer(commande);
    v.cliquer(choix);
    v.cliquer(choix);
    expect(v.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(v.ecriture).toHaveBeenCalledWith(1, attendu));
  },
);

it("retire un fil depuis la modification de la colonne", async () => {
  const v = monter({ id: "12" });
  await v.findByRole("article");
  v.cliquer("Options · Réglé");
  v.cliquer("Modifier cette étape");
  v.cliquer("Retirer du workflow · Chaise");
  await waitFor(() =>
    expect(v.ecriture).toHaveBeenCalledWith(1, {
      action: "retirer",
      workflow: 12,
      fil: "un",
    }),
  );
});

it("ancre les options en haut ou en bas, sans fermeture au clic dans le champ", () => {
  const fermer = vi.fn();
  const v = render(() => (
    <Panneau
      titre="Options"
      fermer={fermer}
      ancre={new DOMRect(30, window.innerHeight - 50, 60, 30)}
    >
      <Saisie
        initial="Nom"
        libelle="Nouveau"
        occupe={false}
        annuler={fermer}
        valider={vi.fn()}
      />
    </Panneau>
  ));
  const cadre = v.getByRole("dialog");
  expect(cadre.getAttribute("data-dessus")).toBe("oui");
  fireEvent.pointerDown(v.getByRole("textbox"));
  expect(cadre.style.getPropertyValue("--droite")).toBe("90px");
  fireEvent.keyDown(v.getByRole("textbox"), { key: "a" });
  fireEvent.input(v.getByRole("textbox"), { target: { value: "  " } });
  flush();
  expect(
    (v.getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(fermer).not.toHaveBeenCalled();
  fireEvent.keyDown(v.getByRole("textbox"), { key: "Escape" });
  fireEvent.pointerDown(cadre);
  expect(fermer).toHaveBeenCalledTimes(2);
});

it("ouvre le panneau sous une commande juste au milieu de l’écran", () => {
  const v = render(() => (
    <Panneau
      titre="Options"
      fermer={vi.fn()}
      ancre={new DOMRect(30, window.innerHeight / 2 - 30, 60, 30)}
    >
      <span>Menu</span>
    </Panneau>
  ));
  expect(v.getByRole("dialog").hasAttribute("data-dessus")).toBe(false);
});

it("garde la dernière étape et permet de quitter l’édition sans enregistrer", async () => {
  const v = monter({ id: "12", unique: true });
  await v.findByRole("article");
  v.getByText("1 message");
  expect(v.queryByText(/Ouvrez un fil/)).toBeNull();
  v.cliquer("Options · Réglé");
  expect(v.queryByRole("button", { name: "Supprimer cette étape" })).toBeNull();
  v.cliquer("Modifier cette étape");
  v.cliquer("Annuler");
  expect(v.queryByRole("textbox")).toBeNull();
  expect(v.ecriture).not.toHaveBeenCalled();
});

it("distingue un tableau supprimé d’une boîte inaccessible", async () => {
  const v = monter({ id: "99" });
  v.getByRole("status");
  await v.findByText(/Ce workflow est introuvable/);
  expect(v.queryByRole("status")).toBeNull();
  expect(v.queryByRole("alert")).toBeNull();
});

it("propose une nouvelle lecture après une erreur de chargement", async () => {
  const options = { id: "12", indisponible: true };
  const v = monter(options);
  await v.findByRole("alert");
  expect(v.queryByText(/Ce workflow est introuvable/)).toBeNull();
  options.indisponible = false;
  v.cliquer("Réessayer");
  await v.findByRole("article");
  expect(v.queryByRole("alert")).toBeNull();
});

it("explique un échec de création sans fermer le panneau", async () => {
  const v = monter({ vide: true });
  await v.findByText("suivre leur progression");
  v.cliquer("Créer un workflow");
  v.requetes.mockResolvedValueOnce(Response.json({}, { status: 409 }));
  v.valider("Achats");
  await v.findByRole("alert");
  expect(nav).not.toHaveBeenCalled();
  expect((v.getByRole("textbox") as HTMLInputElement).value).toBe("Achats");
});

it("retourne à la liste seulement après suppression du tableau", async () => {
  const v = monter({ id: "12" });
  await v.findByRole("article");
  v.cliquer("Options · Réglé");
  v.cliquer("Supprimer cette étape");
  v.cliquer("Supprimer cette étape");
  await waitFor(() => expect(v.confirmer).toHaveBeenCalledOnce());
  expect(nav).not.toHaveBeenCalled();
  v.cliquer("Options du workflow");
  v.cliquer("Supprimer ce workflow");
  v.cliquer("Supprimer ce workflow");
  await waitFor(() =>
    expect(nav).toHaveBeenCalledWith("/workflows", { replace: true }),
  );
});

it("recharge les cartes du tableau après une panne", async () => {
  const options = { id: "12", panneCartes: true };
  const v = monter(options);
  await v.findByRole("alert");
  v.getByRole("region", { name: "Réglé" });
  options.panneCartes = false;
  v.cliquer("Réessayer");
  await v.findByText("Chaise");
  expect(v.queryByRole("alert")).toBeNull();
});

it("ne propose aucun classement pour une boîte déconnectée", () => {
  const v = monter({ unifie: true, fils: ["9:un"] });
  v.cliquer("Workflow");
  within(v.getByRole("dialog")).getByRole("alert");
  expect(v.queryByRole("textbox")).toBeNull();
});

it("indique comment ajouter le premier fil sans requête de cartes superflue", async () => {
  const v = monter({ id: "12" });
  v.requetes.mockResolvedValueOnce(
    Response.json([{ ...achat, etapes: [achat.etapes[0]] }]),
  );
  await v.suivi.relire(alice.id);
  flush();
  await v.findByText(/Ouvrez un fil/);
  expect(v.queryByRole("article")).toBeNull();
  expect(v.requetes.mock.calls.some(([url]) => url.endsWith("/12"))).toBe(
    false,
  );
});
