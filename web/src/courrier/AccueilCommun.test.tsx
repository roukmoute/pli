import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { fil, page } from "../../tests/fils";
import App from "../App";
import { choisirReception, confirmerBoite } from "../sync/onglet";
import { vueDuChemin } from "../sync/piles";

const alice = "alice@recette.test",
  bob = "bob@recette.test";
afterEach(() => {
  confirmerBoite();
  choisirReception("toutes");
  history.replaceState(null, "", "/");
});
function accueil(route: string, pluriel: boolean) {
  confirmerBoite();
  history.replaceState(null, "", route);
  const requetes = vi.fn(async (url: string, options: RequestInit) => {
    const compte = new Headers(options.headers).get("X-Pli-Compte");
    if (url === "/api/v1/session")
      return Response.json({
        account_id: 2,
        address: bob,
        expires_at: Math.floor(Date.now() / 1000) + 300,
        plusieurs_boites: pluriel,
      });
    if (url === "/api/v1/views/reception?unifiee=1") {
      expect(compte).toBe("2");
      const boites = [alice, bob].map((adresse, i) => ({
        id: i + 1,
        adresse,
        total: 1,
        revision: 2,
        en_attente: 0,
        etiquette: { nom: adresse.split("@")[0], couleur: i },
      }));
      return Response.json({
        boites,
        nouveaux: [
          { ...fil("A", 22), compte: 1 },
          { ...fil("B", 21), compte: 2 },
        ],
        deja_vus: [],
        total: 2,
        curseur_suivant: null,
      });
    }
    if (url === "/api/v1/views/reception")
      return Response.json({ ...page([fil("B", 21)]), compte: 2 });
    if (url === "/api/v1/threads/B") return Response.json([]);
    if (url === "/api/v1/threads/B/open")
      return Response.json({ compte: 2, revision: 2 });
    if (url === "/api/v1/folders") return Response.json({ folders: [] });
    if (url === "/api/v1/accounts")
      return Response.json({
        boites: [alice, bob].map((adresse, i) => ({ id: i + 1, adresse })),
        gestion: false,
      });
    return Response.json({});
  });
  vi.stubGlobal("fetch", requetes);
  const vue = render(() => <App />);
  return { ...vue, requetes };
}

it.each(["/", "/reception?boite=2"])(
  "ouvre la réception commune dès l’entrée par %s",
  async (chemin) => {
    const vue = accueil(chemin, true);
    await vue.findByText("Lettre A");
    await vue.findByText("Lettre B");
    expect(
      vue.getByRole("button", { name: "Boîtes · Toutes les boîtes" }),
    ).toBeDefined();
    expect(
      Array.from(vue.container.querySelectorAll("[data-fil] small"), (s) =>
        s.getAttribute("title"),
      ),
    ).toEqual([alice, bob]);
  },
);

it.each([
  ["/reception/boite?boite=2", true],
  ["/reception?boite=2", false],
] as const)(
  "respecte la portée individuelle pour %s",
  async (chemin, plusieurs) => {
    const vue = accueil(chemin, plusieurs);
    await vue.findByText("Lettre B");
    await waitFor(() =>
      expect(
        plusieurs
          ? vue.getByRole("button", { name: `Boîtes · ${bob}` })
          : vue.getByRole("link", { name: bob }),
      ).toBeDefined(),
    );
    expect(vue.queryByText("Lettre A")).toBeNull();
    fireEvent.click(vue.getByText("Lettre B"));
    await waitFor(() => expect(location.pathname).toBe("/fil/B"));
    const liste = chemin.split("?")[0];
    expect(history.state?.retour).toBe(liste);
    expect(vueDuChemin(liste)).toBe("reception");
    expect(vue.requetes.mock.calls.map(([url]) => url)).not.toContain(
      "/api/v1/views/reception?unifiee=1",
    );
  },
);

it.each([
  ["/", true],
  ["/reception/boite?boite=2", false],
] as const)(
  "ouverte depuis %s, la page de compte dit si l’avatar portait toutes les boîtes",
  async (chemin, toutes) => {
    const vue = accueil(chemin, true);
    await vue.findByText("Lettre B");
    fireEvent.click(
      vue.getByRole("button", {
        name: `Boîtes · ${toutes ? "Toutes les boîtes" : bob}`,
      }),
    );
    fireEvent.click(
      await vue.findByRole("link", { name: "Comptes et réglages" }),
    );
    await vue.findByRole("heading", { name: "Comptes et réglages" });
    const courante = await vue.findByRole("button", { name: bob });
    expect(courante.getAttribute("aria-current")).toBe(toutes ? null : "true");
    expect(
      vue
        .getByRole("button", { name: "Toutes les boîtes" })
        .hasAttribute("disabled"),
    ).toBe(toutes);
  },
);

it("ouverte sans page d’origine, la page de compte porte la boîte courante", async () => {
  const erreurs = vi.spyOn(console, "error");
  const vue = accueil("/compte", true);
  await vue.findByRole("heading", { name: "Comptes et réglages" });
  const courante = await vue.findByRole("button", { name: bob });
  expect(courante.getAttribute("aria-current")).toBe("true");
  expect(erreurs).not.toHaveBeenCalled();
  erreurs.mockRestore();
});

it("garde la boîte choisie pour la Réception du menu, puis revient à toutes sur demande", async () => {
  const vue = accueil("/", true);
  await vue.findByText("Lettre A");
  // Choisir sa boîte dans la Réception réunie la garde d’une liste à l’autre.
  const boites = vue.getByRole("list", {
    name: "Boîtes réunies dans Réception",
  });
  fireEvent.click(
    within(boites).getByRole("button", { name: new RegExp(bob) }),
  );
  await waitFor(() => expect(location.pathname).toBe("/reception/boite"));
  await vue.findByText("Lettre B");
  history.pushState(null, "", "/reception");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(() => expect(location.pathname).toBe("/reception"));
  await vue.findByText("Lettre B");
  expect(vue.queryByText("Lettre A")).toBeNull();
  await waitFor(() =>
    expect(vue.getByRole("button", { name: `Boîtes · ${bob}` })).toBeDefined(),
  );
  fireEvent.click(
    await vue.findByRole("button", { name: "Revenir à toutes les boîtes" }),
  );
  await vue.findByText("Lettre A");
  expect(
    vue.getByRole("button", { name: "Boîtes · Toutes les boîtes" }),
  ).toBeDefined();
  expect(
    vue.queryByRole("button", { name: "Revenir à toutes les boîtes" }),
  ).toBeNull();
});
