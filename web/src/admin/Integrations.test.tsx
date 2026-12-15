import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ReglagesIntegrations } from "./Integrations";

afterEach(() => {
  vi.unstubAllGlobals();
});

function serveur(reponses: (() => Response)[]) {
  const appels: [string, string | undefined, unknown, string | null][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const entetes = new Headers(init.headers);
      appels.push([url, init.method, init.body, entetes.get("Authorization")]);
      const reponse = reponses.shift();
      if (!reponse) throw new Error("Requête inattendue.");
      return reponse();
    }),
  );
  return appels;
}

it("lit puis change kDrive pour toute l’instance", async () => {
  const appels = serveur([
    () => Response.json({ kdrive: true }),
    () => Response.json({ kdrive: false }),
  ]);
  const vue = render(() => <ReglagesIntegrations token="jeton-admin" />);
  const caseKdrive = (await vue.findByLabelText(
    "Permettre kDrive dans la rédaction",
  )) as HTMLInputElement;
  expect(caseKdrive.checked).toBe(true);
  // Rien n’est encore enregistré.
  expect(vue.queryByRole("status")).toBeNull();
  fireEvent.click(caseKdrive);
  await vue.findByText("Intégrations enregistrées.");
  await waitFor(() => expect(caseKdrive.checked).toBe(false));
  expect(vue.queryByRole("alert")).toBeNull();
  expect(appels).toEqual([
    ["/api/admin/v1/integrations", "GET", undefined, "Bearer jeton-admin"],
    [
      "/api/admin/v1/integrations",
      "PUT",
      JSON.stringify({ kdrive: false }),
      "Bearer jeton-admin",
    ],
  ]);
});

it("dit un échec de lecture ou d’enregistrement", async () => {
  serveur([() => new Response(null, { status: 500 })]);
  const vue = render(() => <ReglagesIntegrations token="jeton-admin" />);
  expect((await vue.findByRole("alert")).textContent).toBe(
    "Les intégrations n’ont pas pu s’enregistrer.",
  );
  expect(vue.queryByRole("checkbox")).toBeNull();
  vue.unmount();
  serveur([
    () => Response.json({ kdrive: true }),
    () => new Response(null, { status: 500 }),
  ]);
  const autre = render(() => <ReglagesIntegrations token="jeton-admin" />);
  fireEvent.click(await autre.findByRole("checkbox"));
  await autre.findByRole("alert");
  expect(autre.queryByRole("status")).toBeNull();
});
