import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { ApiError } from "../sync/api";
import { CadreLettre } from "./CadreLettre";
import Clips from "./Clips";
import { ConfirmerGeste } from "./Confirmation";

beforeEach(() => {
  vi.spyOn(navigator, "vendor", "get").mockReturnValue("");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function ouvrir(apercu = false, requete = vi.fn()) {
  const confirmer = vi.fn();
  const vue = render(() => (
    <ConfirmerGeste value={() => confirmer}>
      <CadreLettre
        id="4-8-3"
        document={{
          sandbox: "allow-popups allow-popups-to-escape-sandbox",
          srcdoc: "<p>Bonsoir !</p>",
        }}
        hauteur="court"
        apercu={apercu}
        requete={requete}
      />
    </ConfirmerGeste>
  ));
  const cadre = vue.container.querySelector("iframe") as HTMLIFrameElement;
  const doc = cadre.contentDocument as Document;
  fireEvent.load(cadre);
  vi.spyOn(cadre, "getBoundingClientRect").mockReturnValue(
    new DOMRect(30, 40, 320, 500),
  );
  function selectionner(texte = "  Bonsoir ! ", haut = 15, vide = false) {
    Object.defineProperty(doc, "getSelection", {
      configurable: true,
      value: () => ({
        isCollapsed: vide,
        toString: () => texte,
        getRangeAt: () => ({
          getBoundingClientRect: () => new DOMRect(10, haut, 120, 21),
        }),
      }),
    });
    doc.dispatchEvent(new Event("selectionchange"));
    flush();
  }
  const bouton = () =>
    vue.queryByRole("button", {
      name: "Enregistrer le clip",
    }) as HTMLButtonElement | null;
  const enregistrer = () =>
    vue.getByRole("button", {
      name: "Enregistrer le clip",
    }) as HTMLButtonElement;
  return {
    vue,
    doc,
    cadre,
    bouton,
    enregistrer,
    selectionner,
    confirmer,
    requete,
  };
}

it("montre le bouton sous la sélection de la lettre, sans exécuter de script ni envoyer de texte avant le clic", async () => {
  const { cadre, selectionner, bouton, enregistrer, requete, confirmer } =
    ouvrir();
  expect(cadre.getAttribute("sandbox")).toBe(
    "allow-same-origin allow-popups allow-popups-to-escape-sandbox",
  );
  expect(bouton()).toBeNull();
  selectionner("    ");
  expect(bouton()).toBeNull();
  selectionner("Une position", 10, true);
  expect(bouton()).toBeNull();
  selectionner();
  const commande = enregistrer();
  expect(commande.style.getPropertyValue("--centre")).toBe("100px");
  expect(commande.style.getPropertyValue("--bord")).toBe("76px");
  expect(commande.hasAttribute("data-dessus")).toBe(false);
  expect(fireEvent.pointerDown(commande)).toBe(false);
  expect(bouton()).toBe(commande);
  expect(requete).not.toHaveBeenCalled();
  const attente = reponseRetenue();
  requete.mockReturnValue(attente.promise);
  fireEvent.click(commande);
  flush();
  expect(commande.disabled).toBe(true);
  expect(requete.mock.calls).toEqual([
    ["/clips", "POST", { message: "4-8-3", texte: "Bonsoir !" }],
  ]);
  expect(confirmer).not.toHaveBeenCalled();
  attente.resolve(new Response(null, { status: 201 }));
  await waitFor(() => expect(bouton()).toBeNull());
  expect(confirmer).toHaveBeenCalledWith({ avis: "clipSaved" });
});

it("réserve les clips à la lecture et laisse les aperçus isolés", () => {
  const { cadre, selectionner, bouton } = ouvrir(true);
  expect(cadre.getAttribute("sandbox")).toBe(
    "allow-popups allow-popups-to-escape-sandbox",
  );
  expect(cadre.tabIndex).toBe(-1);
  selectionner();
  expect(bouton()).toBeNull();
});

it("place le bouton au-dessus en bas de page et laisse le clavier entrer puis sortir", () => {
  const { selectionner, bouton, enregistrer, doc, vue } = ouvrir();
  const liberer = vi.spyOn(doc, "removeEventListener");
  const rendre = vi.spyOn(window, "removeEventListener");
  const limite = window.innerHeight - 40 - 21 - 60;
  selectionner("Bonsoir", limite);
  expect(enregistrer().hasAttribute("data-dessus")).toBe(false);
  selectionner("Bonsoir", limite + 1);
  expect(enregistrer().hasAttribute("data-dessus")).toBe(true);
  expect(enregistrer().style.getPropertyValue("--bord")).toBe(
    `${limite + 41}px`,
  );
  expect(fireEvent.keyDown(doc, { key: "Tab", shiftKey: true })).toBe(true);
  const prendre = vi.spyOn(enregistrer(), "focus");
  expect(fireEvent.keyDown(doc, { key: "Tab" })).toBe(false);
  expect(prendre).toHaveBeenCalledWith({ preventScroll: true });
  expect(document.activeElement).toBe(enregistrer());
  fireEvent.keyDown(enregistrer(), { key: "a" });
  flush();
  expect(bouton()).toBeTruthy();
  fireEvent.keyDown(enregistrer(), { key: "Escape" });
  flush();
  expect(bouton()).toBeNull();
  expect(fireEvent.keyDown(doc, { key: "Tab" })).toBe(true);
  for (const quitter of [
    () => fireEvent.keyDown(doc, { key: "Escape" }),
    () => fireEvent.pointerDown(document.body),
    () => fireEvent.scroll(doc.body),
    () => fireEvent.scroll(document.body),
    () => fireEvent.resize(window),
  ]) {
    selectionner();
    expect(bouton()).toBeTruthy();
    quitter();
    flush();
    expect(bouton()).toBeNull();
  }
  expect(rendre).toHaveBeenCalledWith("scroll", expect.any(Function), true);
  vue.unmount();
  expect(liberer).toHaveBeenCalledWith("scroll", expect.any(Function), true);
});

it("conserve la sélection pour réessayer et explique un extrait trop long", async () => {
  const { selectionner, enregistrer, confirmer, requete } = ouvrir();
  selectionner();
  for (const [erreur, avis] of [
    [new Error(), "clipSaveError"],
    [new ApiError(400, "autre", ""), "clipSaveError"],
    [new ApiError(422, "extrait_invalide", ""), "clipTooLong"],
  ] as const) {
    confirmer.mockClear();
    requete.mockRejectedValueOnce(erreur);
    fireEvent.click(enregistrer());
    await waitFor(() => expect(confirmer).toHaveBeenCalledWith({ avis }));
    expect(enregistrer().disabled).toBe(false);
  }
});

const premier = {
  id: 7,
  fil: "1/plan",
  message: "4-8-3",
  nom: "Noa",
  adresse: "noa@recette.test",
  objet: "Plan",
  texte: "<b>Étage 4</b>",
};

it("ouvre chaque lettre par son lien, retire un seul clip et explique le premier geste", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([
        premier,
        { ...premier, nom: null, objet: "", id: 2, texte: "Suite" },
        { ...premier, nom: null, adresse: null, id: 3, texte: "Fin" },
      ]),
    );
  vi.stubGlobal("fetch", fetch);
  const confirmer = vi.fn();
  const vue = render(() => (
    <ConfirmerGeste value={() => confirmer}>
      <Clips />
    </ConfirmerGeste>
  ));
  const lien = await vue.findByRole("link", { name: /Noa dans Plan/ });
  expect(lien.getAttribute("href")).toBe("/fil/1%2Fplan/message/4-8-3");
  expect(lien.querySelector("mark")?.textContent).toBe(premier.texte);
  expect(lien.querySelector("b")).toBeNull();
  expect(
    vue.getByRole("link", { name: /noa@recette.test dans Sans objet/ }),
  ).toBeTruthy();
  expect(
    vue.getByRole("link", { name: /Expéditeur inconnu dans Plan/ }),
  ).toBeTruthy();
  const retirer = () =>
    vue.getAllByRole("button", {
      name: "Supprimer le clip",
    })[0] as HTMLButtonElement;
  const attente = reponseRetenue();
  fetch.mockReturnValueOnce(attente.promise);
  fireEvent.click(retirer());
  flush();
  expect(retirer().disabled).toBe(true);
  attente.resolve(Response.error());
  await waitFor(() =>
    expect(confirmer).toHaveBeenCalledWith({ avis: "clipRemoveError" }),
  );
  expect(retirer().disabled).toBe(false);
  expect(lien.isConnected).toBe(true);
  fetch.mockResolvedValue(new Response(null, { status: 204 }));
  for (const id of [7, 2, 3]) {
    const commande = retirer();
    fireEvent.click(commande);
    await waitFor(() => expect(commande.isConnected).toBe(false));
    expect(fetch).toHaveBeenLastCalledWith(
      `/api/v1/clips/${id}`,
      expect.objectContaining({ method: "DELETE" }),
    );
  }
  expect(confirmer).toHaveBeenCalledWith({ avis: "clipRemoved" });
  expect(vue.getByText(/sélectionne le texte/)).toBeTruthy();
});

it("propose une nouvelle lecture en cas d’échec sans annoncer une liste vide", async () => {
  const attente = reponseRetenue();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(attente.promise)
      .mockResolvedValueOnce(Response.json([])),
  );
  const vue = render(() => <Clips />);
  expect(vue.getByRole("status").textContent).toContain("Chargement des clips");
  attente.resolve(Response.error());
  await vue.findByRole("alert");
  expect(vue.queryByText(/sélectionne le texte/)).toBeNull();
  fireEvent.click(vue.getByRole("button", { name: "Réessayer" }));
  await vue.findByText(/sélectionne le texte/);
  expect(vue.queryByRole("alert")).toBeNull();
});

it("suit le cadre actif sur WebKit sans réafficher le bouton après fermeture", () => {
  vi.useFakeTimers();
  vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
  const { vue, cadre, doc, bouton, enregistrer } = ouvrir();
  const texte = doc.createTextNode("Texte à retenir");
  doc.body.append(texte);
  const position = doc.createRange();
  position.selectNodeContents(texte);
  Object.assign(position, {
    getBoundingClientRect: () => new DOMRect(10, 20, 40, 12),
  });
  const selection = doc.getSelection() as Selection;
  selection.addRange(position);
  function attendre() {
    vi.advanceTimersByTime(120);
    flush();
  }
  attendre();
  expect(bouton()).toBeNull();
  cadre.focus();
  fireEvent.blur(window);
  attendre();
  const action = enregistrer();
  attendre();
  expect(bouton()).toBe(action);
  doc.documentElement.scrollTop = 100;
  attendre();
  expect(bouton()).toBeNull();
  attendre();
  expect(bouton()).toBeNull();
  vi.spyOn(doc, "getSelection").mockReturnValueOnce(null);
  attendre();
  selection.removeAllRanges();
  attendre();
  selection.addRange(position);
  attendre();
  expect(bouton()).not.toBeNull();
  enregistrer().focus();
  attendre();
  expect(bouton()).toBe(document.activeElement);
  cadre.focus();
  fireEvent.blur(window);
  attendre();
  const autre = document.createElement("button");
  vue.container.append(autre);
  autre.focus();
  attendre();
  expect(bouton()).toBeNull();
  vue.unmount();
});
