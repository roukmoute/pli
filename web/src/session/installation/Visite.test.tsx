import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../../tests/reponse-retenue";
import { choisirLangue } from "../../i18n";
import type { Session } from "../../sync/session";
import { PremierAcces } from "../PremierAcces";
import Visite from "./Visite";

const adresse = "nora+perso@courrier.test";
const lettre = { sujet: "bienvenue", recu: 450, lecture: null };
afterEach(() => {
  history.replaceState(null, "", "/");
  choisirLangue("fr");
});
function visite() {
  const terminer = vi.fn();
  const appel = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", appel);
  const vue = render(() => <Visite adresse={adresse} terminer={terminer} />);
  const clic = async (name: string | RegExp) =>
    fireEvent.click(await vue.findByRole("button", { name }));
  async function trier() {
    await clic("C’est parti !");
    expect(vue.getByRole("complementary").textContent).toContain(
      "Bienvenue dans Pli",
    );
    await clic("Suivant");
    expect(vue.getByRole("heading", { level: 1 }).textContent).toBe(
      "Réception",
    );
    expect(vue.getByRole("complementary").textContent).toContain(
      "Une lettre vous attend",
    );
    await clic(/Nouveaux expéditeurs 1/);
    expect(vue.getByRole("heading", { level: 1 }).textContent).toBe(
      "Nouveaux expéditeurs",
    );
    expect(vue.getByRole("complementary").textContent).toContain(
      "Essayez « Oui »",
    );
  }
  return { vue, appel, terminer, clic, trier };
}

it("garde le même écran sur une coupure et n’écrit que le choix interne", async () => {
  const { vue, appel, terminer, clic, trier } = visite();
  expect(vue.getByText(adresse)).toBeTruthy();
  expect(vue.queryByRole("alert")).toBeNull();
  await trier();
  expect(appel).not.toHaveBeenCalled();
  appel.mockRejectedValueOnce(new Error("Hors ligne"));
  await clic("Oui");
  expect(await vue.findByRole("alert")).toBeTruthy();
  expect(terminer).not.toHaveBeenCalled();
  const pause = reponseRetenue();
  appel.mockReturnValueOnce(pause.promise);
  await clic("Oui");
  await waitFor(() =>
    expect(vue.getByRole("button", { name: "Non" })).toHaveProperty(
      "disabled",
      true,
    ),
  );
  expect(appel).toHaveBeenLastCalledWith(
    "/api/v1/welcome",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "accepter" }),
    }),
  );
  pause.resolve(Response.json([lettre]));
  await vue.findByRole("heading", { name: "La voilà !" });
  await clic(/Premiers pas dans Pli/);
  expect(location.pathname).toBe("/conseils/bienvenue");
  expect(terminer).toHaveBeenCalledWith([
    { sujet: "bienvenue", recu: 450, nouvelle: true },
  ]);
  expect(appel).toHaveBeenCalledTimes(2);
});

it("conserve le focus hors du cycle de tabulation et permet de passer dès l’accueil", async () => {
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  try {
    const { vue, appel, terminer, clic } = visite();
    const page = vue.getByRole("main");
    expect(page.getAttribute("tabindex")).toBe("-1");
    await waitFor(() => expect(document.activeElement).toBe(page));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    appel.mockResolvedValueOnce(Response.json([]));
    await clic("Passer la visite");
    await waitFor(() => expect(terminer).toHaveBeenCalledWith([]));
    expect(appel).toHaveBeenCalledWith(
      "/api/v1/welcome",
      expect.objectContaining({ body: JSON.stringify({ action: "passer" }) }),
    );
  } finally {
    focus.mockRestore();
  }
});

it("le bouton Non clôt la visite sans accepter un expéditeur", async () => {
  const { appel, terminer, clic, trier } = visite();
  await trier();
  appel.mockResolvedValueOnce(Response.json([]));
  await clic("Non");
  await waitFor(() => expect(terminer).toHaveBeenCalledWith([]));
  expect(appel).toHaveBeenCalledWith(
    "/api/v1/welcome",
    expect.objectContaining({ body: '{"action":"passer"}' }),
  );
});
it("la lettre acceptée peut attendre dans la vraie Réception", async () => {
  const { appel, terminer, clic, trier } = visite();
  await trier();
  appel.mockResolvedValueOnce(Response.json([lettre]));
  await clic("Oui");
  await clic("Aller à ma boîte");
  expect(appel).toHaveBeenCalledTimes(1);
  expect(terminer).toHaveBeenCalledWith([
    expect.objectContaining({ sujet: "bienvenue" }),
  ]);
  expect(location.pathname).toBe("/");
});

it.each([
  [],
  [{ ...lettre, lecture: 500 }],
  [{ sujet: "tri", recu: 454, lecture: null }],
])("respecte la décision d’un autre onglet %j", async (...liste) => {
  const { appel, terminer, clic, trier } = visite();
  await trier();
  appel.mockResolvedValueOnce(Response.json(liste));
  await clic("Oui");
  await waitFor(() => expect(terminer).toHaveBeenCalled());
});

function ouvrir(bienvenue: Session["bienvenue"], chemin = "/reception") {
  history.replaceState(null, "", chemin);
  const session = {
    account_id: 5,
    address: adresse,
    expires_at: 500,
    bienvenue,
  };
  return render(() => (
    <PremierAcces session={session} attente="Ouverture">
      {(lettres) => <p>Courrier {lettres().length}</p>}
    </PremierAcces>
  ));
}
it("passe la visite en anglais et ne la redémarre pas après ce choix", async () => {
  choisirLangue("en");
  const appel = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal("fetch", appel);
  const vue = ouvrir("visite", "/");
  fireEvent.click(await vue.findByRole("button", { name: "Skip the tour" }));
  expect(await vue.findByText("Courrier 0")).toBeTruthy();
  expect(vue.queryByText("Skip the tour")).toBeNull();
});
it("laisse les liens directs et les utilisateurs existants entrer dans le courrier", () => {
  const lien = ouvrir("visite", "/fil/un");
  expect(lien.getByText("Courrier 0")).toBeTruthy();
  lien.unmount();
  const connexion = ouvrir(undefined);
  expect(connexion.getByText("Courrier 0")).toBeTruthy();
  connexion.unmount();
  expect(
    ouvrir([{ sujet: "tri", recu: 1, nouvelle: true }]).getByText("Courrier 1"),
  ).toBeTruthy();
});
