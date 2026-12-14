import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { AnnonceFederation } from "../sync/federation";
import Login, { type AccesFederation } from "./Login";
import { labels } from "./language";

function acces(annonce: AnnonceFederation | Error = {}) {
  return {
    lire: vi.fn(() =>
      annonce instanceof Error
        ? Promise.reject(annonce)
        : Promise.resolve(annonce),
    ),
    abandonner: vi.fn(() => Promise.resolve()),
  } satisfies AccesFederation;
}

function monter(federation: AccesFederation, onOpen = vi.fn()) {
  return render(() => (
    <Login
      text={labels.fr}
      expired={false}
      onOpen={onOpen}
      federation={federation}
    />
  ));
}

afterEach(() => {
  history.replaceState(null, "", "/");
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it.each([[{}], [new Error("panne")]])(
  "garde la page de connexion inchangée sans fournisseur joignable (%o)",
  async (annonce) => {
    const federation = acces(annonce);
    const view = monter(federation);
    await waitFor(() => expect(federation.lire).toHaveBeenCalledOnce());
    expect(view.queryByRole("link")).toBeNull();
    expect(view.queryByText(/ou avec votre adresse/)).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    view.getByRole("button", { name: "Se connecter" });
  },
);

it("part chez le fournisseur avec le choix de l’appareil de confiance", async () => {
  const view = monter(acces({ fournisseur: { libelle: "Dex de recette" } }));
  const lien = (await view.findByRole("link", {
    name: "Se connecter avec Dex de recette",
  })) as HTMLAnchorElement;
  view.getByText("ou avec votre adresse de messagerie");
  expect(lien.getAttribute("href")).toBe("/api/v1/federation/debut");
  // Le test reste sur la page : seul compte ce que le lien emporte.
  lien.addEventListener("click", (e) => e.preventDefault());
  fireEvent.click(lien);
  expect(lien.getAttribute("href")).toBe("/api/v1/federation/debut");
  expect(sessionStorage.getItem("pli.federation.confiance")).toBe("0");
  fireEvent.click(view.getByLabelText("Appareil de confiance"));
  fireEvent.click(lien);
  expect(lien.getAttribute("href")).toBe(
    "/api/v1/federation/debut?confiance=1",
  );
  expect(sessionStorage.getItem("pli.federation.confiance")).toBe("1");
});

it.each([
  ["inconnue", "alert", "Aucun profil ne correspond à cette identité."],
  ["refusee", "alert", "La connexion fédérée n’a pas abouti."],
  ["deja_liee", "alert", "La connexion fédérée n’a pas abouti."],
  ["indisponible", "alert", "Le fournisseur d’identité ne répond pas."],
  ["annulee", "status", "Connexion fédérée annulée."],
] as const)(
  "annonce l’issue « %s » d’un retour, puis la retire de l’adresse",
  async (issue, role, debut) => {
    history.replaceState(null, "", `/?federation=${issue}&lien=1`);
    const view = monter(acces({ fournisseur: { libelle: "Dex" } }));
    const message = view.getByText((texte) => texte.startsWith(debut));
    expect(message.getAttribute("role")).toBe(role);
    expect(location.search).toBe("?lien=1");
    await view.findByRole("link", { name: "Se connecter avec Dex" });
  },
);

it("tait une issue qu’il ne connaît pas", () => {
  history.replaceState(null, "", "/?federation=autre");
  const view = monter(acces());
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("status")).toBeNull();
  expect(location.search).toBe("");
});

it("propose de rattacher une identité reconnue, ou d’y renoncer", async () => {
  const federation = acces({
    fournisseur: { libelle: "Dex", attente: "dana@recette.test" },
  });
  const view = monter(federation);
  const identite = await view.findByText("dana@recette.test");
  expect(identite.closest("[role=status]")?.textContent).toContain(
    "Identité reconnue :",
  );
  view.getByText(/Indiquez une seule fois l’adresse principale/);
  expect(view.queryByRole("link")).toBeNull();
  federation.lire.mockResolvedValueOnce({ fournisseur: { libelle: "Dex" } });
  fireEvent.click(
    view.getByRole("button", { name: "Ne pas rattacher cette identité" }),
  );
  await view.findByRole("link", { name: "Se connecter avec Dex" });
  expect(federation.abandonner).toHaveBeenCalledOnce();
  expect(view.queryByText("dana@recette.test")).toBeNull();
});

it("relit l’annonce même si l’abandon échoue", async () => {
  const federation = acces({
    fournisseur: { libelle: "Dex", attente: "dana@recette.test" },
  });
  federation.abandonner.mockRejectedValueOnce(new Error("coupure"));
  const view = monter(federation);
  fireEvent.click(
    await view.findByRole("button", {
      name: "Ne pas rattacher cette identité",
    }),
  );
  await waitFor(() => expect(federation.lire).toHaveBeenCalledTimes(2));
});

it("demande l’adresse principale quand la boîte prouvée est secondaire", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        Response.json(
          { code: "rattachement_principal", message: "Refus" },
          { status: 403 },
        ),
      ),
    ),
  );
  const onOpen = vi.fn();
  const view = monter(
    acces({ fournisseur: { libelle: "Dex", attente: "dana@recette.test" } }),
    onOpen,
  );
  fireEvent.input(view.getByLabelText("Adresse de messagerie"), {
    target: { value: "bob@recette.test" },
  });
  fireEvent.input(view.getByLabelText("Secret de messagerie"), {
    target: { value: "secret-fictif" },
  });
  fireEvent.submit(view.getByRole("button", { name: "Se connecter" }));
  const alerte = await view.findByRole("alert");
  expect(alerte.textContent).toBe(
    "Rattachez votre identité avec l’adresse principale de votre profil.",
  );
  expect(onOpen).not.toHaveBeenCalled();
});
