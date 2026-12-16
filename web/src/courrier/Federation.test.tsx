import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { AnnonceFederation } from "../sync/federation";
import { type AccesReglagesFederation, ReglagesFederation } from "./Federation";

function acces(...annonces: (AnnonceFederation | Error)[]) {
  const lire = vi.fn<() => Promise<AnnonceFederation>>();
  for (const annonce of annonces)
    if (annonce instanceof Error) lire.mockRejectedValueOnce(annonce);
    else lire.mockResolvedValueOnce(annonce);
  return {
    lire,
    detacher: vi.fn(() => Promise.resolve()),
  } satisfies AccesReglagesFederation;
}

afterEach(() => {
  history.replaceState(null, "", "/");
});

it.each([[{}], [{ fournisseur: { libelle: "Dex" } }], [new Error("panne")]])(
  "se tait sans fournisseur ou hors session de gestion (%o)",
  async (annonce) => {
    const federation = acces(annonce);
    const view = render(() => <ReglagesFederation acces={federation} />);
    await waitFor(() => expect(federation.lire).toHaveBeenCalledOnce());
    expect(view.container.textContent).toBe("");
  },
);

it("rattache l’identité par le fournisseur", async () => {
  const federation = acces({
    fournisseur: { libelle: "Dex", rattachee: false },
  });
  const view = render(() => <ReglagesFederation acces={federation} />);
  await view.findByRole("heading", { name: "Connexion fédérée" });
  view.getByText(/Chaque boîte garde son propre secret de messagerie/);
  const lien = view.getByRole("link", { name: "Rattacher mon identité (Dex)" });
  expect(lien.getAttribute("href")).toBe(
    "/api/v1/federation/debut?rattacher=1",
  );
  // Sans « external », le routeur de l’application garde le lien pour lui et le service
  // ne part jamais chez le fournisseur.
  expect(lien.getAttribute("rel")).toBe("external");
  expect(view.queryByRole("button")).toBeNull();
});

it("détache une identité rattachée, puis relit l’annonce", async () => {
  const federation = acces(
    { fournisseur: { libelle: "Dex", rattachee: true } },
    { fournisseur: { libelle: "Dex", rattachee: false } },
  );
  const view = render(() => <ReglagesFederation acces={federation} />);
  await view.findByText("Votre identité ouvre ce profil. (Dex)");
  expect(view.queryByRole("link")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Détacher mon identité" }));
  await view.findByRole("link", { name: "Rattacher mon identité (Dex)" });
  expect(federation.detacher).toHaveBeenCalledOnce();
  expect(view.queryByRole("alert")).toBeNull();
});

it("désactive le détachement en cours, puis signale son échec", async () => {
  const federation = acces({
    fournisseur: { libelle: "Dex", rattachee: true },
  });
  let echouer!: (cause: Error) => void;
  federation.detacher.mockReturnValueOnce(
    new Promise<void>((_, reject) => {
      echouer = reject;
    }),
  );
  const view = render(() => <ReglagesFederation acces={federation} />);
  const bouton = (await view.findByRole("button", {
    name: "Détacher mon identité",
  })) as HTMLButtonElement;
  expect(view.queryByRole("alert")).toBeNull();
  fireEvent.click(bouton);
  await waitFor(() => expect(bouton.disabled).toBe(true));
  echouer(new Error("coupure"));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Le détachement n’a pas abouti.",
  );
  expect(federation.lire).toHaveBeenCalledOnce();
  expect(
    (
      view.getByRole("button", {
        name: "Détacher mon identité",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

it.each([
  ["rattachee", "status", "Identité rattachée."],
  ["deja_liee", "alert", "Cette identité ouvre déjà un autre profil."],
  [
    "refusee",
    "alert",
    "Le rattachement n’a pas abouti. Reconnectez-vous puis réessayez.",
  ],
  [
    "annulee",
    "alert",
    "Le rattachement n’a pas abouti. Reconnectez-vous puis réessayez.",
  ],
  [
    "indisponible",
    "alert",
    "Le rattachement n’a pas abouti. Reconnectez-vous puis réessayez.",
  ],
] as const)(
  "annonce l’issue « %s » du retour du fournisseur",
  async (issue, role, texte) => {
    history.replaceState(null, "", `/reglages?federation=${issue}`);
    const federation = acces({
      fournisseur: { libelle: "Dex", rattachee: issue === "rattachee" },
    });
    const view = render(() => <ReglagesFederation acces={federation} />);
    const message = await view.findByText(texte);
    expect(message.getAttribute("role")).toBe(role);
    expect(location.search).toBe("");
  },
);
