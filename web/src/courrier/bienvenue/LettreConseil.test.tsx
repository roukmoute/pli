import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { choisirLangue } from "../../i18n";
import type { Conseil } from "../../sync/bienvenue";
import { texte } from "./contenu";
import LettreConseil from "./LettreConseil";
import { entete } from "./sujets";

const naviguer = vi.fn();
let sujet = "";
vi.mock("@solidjs/router", () => ({
  useParams: () => ({ sujet }),
  useNavigate: () => naviguer,
}));
afterEach(() => choisirLangue("fr"));

const adresse = "nora+perso@courrier.test";
const bienvenue = { sujet: "bienvenue", recu: 200, nouvelle: true } as const;

function ouvrir(chemin: string, lettres: Conseil[], reponse: unknown[]) {
  sujet = chemin;
  const actualiser = vi.fn();
  const appel = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(reponse));
  vi.stubGlobal("fetch", appel);
  const vue = render(() => (
    <LettreConseil
      adresse={adresse}
      lettres={lettres}
      actualiser={actualiser}
    />
  ));
  return { vue, actualiser, appel };
}

it("l’ouverture de la lettre de bienvenue ajoute les conseils renvoyés par Pli", async () => {
  const { vue, actualiser, appel } = ouvrir(
    "bienvenue",
    [bienvenue],
    [
      { sujet: "bienvenue", recu: 200, lecture: 225 },
      { sujet: "tri", recu: 225, lecture: null },
    ],
  );
  await waitFor(() =>
    expect(actualiser).toHaveBeenCalledWith([
      { ...bienvenue, nouvelle: false, lecture: 225 },
      { sujet: "tri", recu: 225, nouvelle: true },
    ]),
  );
  expect(appel).toHaveBeenCalledWith(
    "/api/v1/welcome",
    expect.objectContaining({
      body: JSON.stringify({ action: "lire", sujet: "bienvenue" }),
    }),
  );
  expect(vue.getByRole("heading", { level: 1 }).textContent).toBe(
    "Premiers pas dans Pli",
  );
  expect(vue.getAllByText(adresse)).toHaveLength(2);
  expect(vue.getByText("Bonjour et bienvenue !")).toBeTruthy();
  expect(
    vue
      .getByRole("link", { name: "Nouveaux expéditeurs" })
      .getAttribute("href"),
  ).toBe("/nouveaux-expediteurs");
});

it.each([
  ["boites", "/compte"],
  ["navigation", "/fichiers"],
  ["tri", "/formation"],
  ["suivi", "/repondre-plus-tard"],
  ["correspondants", "/historique-du-tri"],
] as const)("le conseil %s ouvre une destination de Pli", async (cle, href) => {
  const { vue, appel } = ouvrir(
    cle,
    [{ sujet: cle, recu: 210, nouvelle: false }],
    [],
  );
  const titre = vue.getByRole("heading", { level: 1 });
  expect(titre.textContent).toBe(entete(cle).titre);
  const paragraphes = () =>
    Array.from(
      vue.getByRole("article").querySelectorAll("p"),
      (p) => p.textContent,
    );
  const [explication, exemple, action] = texte().conseils[cle];
  expect(paragraphes().slice(0, 2)).toEqual([explication, exemple]);
  expect(vue.getByRole("link", { name: action })).toBeTruthy();
  expect(
    vue.getByRole("article").querySelector("a")?.getAttribute("href"),
  ).toBe(href);
  const francais = titre.textContent;
  choisirLangue("en");
  await waitFor(() => expect(titre.textContent).not.toBe(francais));
  expect(vue.getByRole("link", { name: "Inbox" })).toBeTruthy();
  expect(paragraphes().slice(0, 2)).toEqual(texte().conseils[cle].slice(0, 2));
  if (cle === "boites")
    expect(vue.getByRole("link", { name: "Open my account" })).toBeTruthy();
  expect(appel).not.toHaveBeenCalled();
});

it.each([
  ["Retirer de Réception", "retirer"],
  ["Marquer comme non lu", "non_lue"],
])("limite « %s » à la lettre consultée", async (nom, action) => {
  const { vue, actualiser, appel } = ouvrir(
    "suivi",
    [{ sujet: "suivi", recu: 210, nouvelle: false }],
    [],
  );
  fireEvent.click(await vue.findByRole("button", { name: nom }));
  await waitFor(() => expect(actualiser).toHaveBeenCalledWith([]));
  expect(appel).toHaveBeenCalledTimes(1);
  expect(appel).toHaveBeenCalledWith(
    "/api/v1/welcome",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action, sujet: "suivi" }),
    }),
  );
  expect(naviguer).toHaveBeenCalledWith("/reception", { replace: true });
});

it("ne recrée pas une lettre retirée en visitant son lien", () => {
  const { vue, appel } = ouvrir("tri", [bienvenue], []);
  expect(vue.queryByRole("article")).toBeNull();
  expect(vue.getByRole("link").getAttribute("href")).toBe("/reception");
  expect(appel).not.toHaveBeenCalled();
});
