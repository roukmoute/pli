import { createRouter } from "@solidjs/router";
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { creerLectures, type Entete } from "../sync/lecture";
import { ActionsMessage, MessageSepare } from "./Original";

const message: Entete = {
  id: "1-2-3",
  nom: null,
  adresse: "alice@recette.test",
  objet: "<Premier>",
  date: 1735689600,
  destinataires: {
    to: [{ name: "Noa", address: "noa@recette.test" }],
    cc: [{ name: null, address: "copie@recette.test" }],
  },
  non_lu: true,
};
const fil = "atelier/1";
function afficher(
  fetch: (url: string) => Promise<Response> | Response,
  m = message,
) {
  vi.stubGlobal("fetch", vi.fn(fetch));
  const cache = creerLectures(() => {});
  const transfert = vi.fn();
  const vue = render(() => (
    <ActionsMessage
      message={m}
      fil={fil}
      cache={cache}
      transferer={transfert}
    />
  ));
  const menu = vue.container.querySelector("details") as HTMLDetailsElement;
  async function plus() {
    menu.open = true;
    fireEvent(menu, new Event("toggle"));
    await vue.findByRole("button", { name: "Afficher les en-têtes" });
  }
  return { vue, cache, transfert, menu, plus };
}
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

it("vise le message de chaque commande et rend le focus après la lecture des en-têtes bruts", async () => {
  const lecture = vi.fn(async (url: string) => {
    expect(url).toBe("/api/v1/messages/1-2-3/headers");
    return new Response("X-Trace: un\r\n deux");
  });
  const { vue, plus, transfert, menu } = afficher(lecture);
  await plus();
  expect(vue.getByText("Télécharger l’EML").getAttribute("href")).toBe(
    "/api/v1/messages/1-2-3/eml",
  );
  expect(vue.getByText("Ouvrir séparément").getAttribute("href")).toBe(
    "/message/atelier%2F1/1-2-3",
  );
  fireEvent.click(
    vue.getByRole("button", { name: "Transférer en pièce jointe" }),
  );
  expect(transfert).toHaveBeenCalledOnce();
  fireEvent.click(vue.getByText("Afficher les en-têtes"));
  const fermer = await vue.findByRole("button", { name: "Fermer" });
  expect(menu.open).toBe(false);
  expect(vue.container.querySelector("pre")?.textContent).toBe(
    "X-Trace: un\r\n deux",
  );
  await waitFor(() => expect(document.activeElement).toBe(fermer));
  fireEvent.click(fermer);
  await waitFor(() => expect(vue.queryByRole("region")).toBeNull());
  expect(document.activeElement).toBe(menu.querySelector("summary"));
});

it("imprime le corps assaini et les participants de la lettre, y compris depuis le cache", async () => {
  const appel = vi.fn(async () =>
    Response.json({
      etat: "disponible",
      contenu: { html: "<p>Lettre à imprimer</p>", pieces: [], images: [] },
    }),
  );
  const { vue, plus, cache } = afficher(appel);
  await cache.corps(message.id).charger();
  await plus();
  fireEvent.click(vue.getByText("Imprimer"));
  const cadre = (await vue.findByTitle("Imprimer")) as HTMLIFrameElement;
  const doc = new DOMParser().parseFromString(cadre.srcdoc, "text/html");
  expect(doc.querySelector("h1")?.textContent).toBe("<Premier>");
  expect(doc.querySelector("header")?.textContent).toContain(
    "alice@recette.test, Noa <noa@recette.test>, copie@recette.test",
  );
  expect(doc.querySelector("header")?.textContent).toMatch(/2025/);
  expect(doc.body.textContent).toContain("Lettre à imprimer");
  expect(cadre.sandbox?.contains("allow-scripts") ?? false).toBe(false);
  expect(appel).toHaveBeenCalledTimes(1);
  const feuille = cadre.contentWindow as Window;
  const imprimer = vi.spyOn(feuille, "print").mockImplementation(() => {});
  fireEvent.load(cadre);
  expect(imprimer).toHaveBeenCalledOnce();
  feuille.dispatchEvent(new Event("afterprint"));
  await waitFor(() => expect(vue.queryByTitle("Imprimer")).toBeNull());
});

it("annonce un échec, réessaie le même original et écarte une réponse tardive", async () => {
  const lente = reponseRetenue();
  const appel = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockReturnValueOnce(lente.promise)
    .mockResolvedValueOnce(new Response("Subject: récent"));
  const { vue, plus } = afficher(appel);
  await plus();
  fireEvent.click(vue.getByText("Afficher les en-têtes"));
  await vue.findByRole("alert");
  await plus();
  fireEvent.click(vue.getByText("Afficher les en-têtes"));
  await plus();
  fireEvent.click(vue.getByText("Afficher les en-têtes"));
  await vue.findByText("Subject: récent");
  lente.resolve(new Response("Subject: périmé"));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  expect(vue.queryByText("Subject: périmé")).toBeNull();
});

it("une impression indisponible ne produit aucune feuille", async () => {
  const { vue, plus } = afficher(async () =>
    Response.json({ etat: "indisponible" }),
  );
  await plus();
  fireEvent.click(vue.getByText("Imprimer"));
  await vue.findByRole("alert");
  expect(vue.queryByTitle("Imprimer")).toBeNull();
});

it.each([
  ["1-2-3", true],
  ["inconnu", false],
] as const)("ouvre le permalien %s en lecture seule", async (id, visible) => {
  history.replaceState(null, "", `/message/atelier%2F1/${id}`);
  const appel = vi.fn(async (url: string) =>
    url.includes("/threads/")
      ? Response.json([message])
      : Response.json({
          etat: "disponible",
          contenu: { html: "Un courrier", pieces: [], images: [] },
        }),
  );
  vi.stubGlobal("fetch", appel);
  const cache = creerLectures(() => {});
  const Routeur = createRouter({
    routes: [
      {
        path: "/message/:fil/:id",
        component: () => <MessageSepare cache={cache} />,
      },
    ],
  });
  const vue = render(() => <Routeur>{(route) => route.children}</Routeur>);
  if (visible) {
    await vue.findByTitle("Contenu du message");
    expect(vue.getByRole("heading").textContent).toBe("<Premier>");
  } else await vue.findByText("Ce fil est indisponible.");
  expect(vue.getByText("Fermer le message").getAttribute("href")).toBe(
    `/fil/atelier%2F1/message/${id}`,
  );
  expect(appel.mock.calls.some(([url]) => url.endsWith("/open"))).toBe(false);
});
