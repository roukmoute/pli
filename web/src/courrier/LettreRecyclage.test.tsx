import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { recyclage } from "../sync/recyclage";
import { ConfirmerGeste } from "./Confirmation";
import { GroupeFils, PresentationRecyclage } from "./LettreRecyclage";

const naviguer = vi.fn();
vi.mock("@solidjs/router", () => ({ useNavigate: () => naviguer }));

it.each([
  [111, ["Pli", "un", "deux"]],
  [110, ["Pli", "un", "deux"]],
  [105, ["un", "Pli", "deux"]],
  [99, ["un", "deux", "Pli"]],
] as const)(
  "insère la lettre datée de %i sans déplacer les autres fils",
  (recu, ordre) => {
    const fils = [
      { id: "un", date: 70, non_lu: false, ouverture: 110_000_000 },
      { id: "deux", date: 100, non_lu: false },
    ];
    const vue = render(() => (
      <GroupeFils
        fils={fils}
        presentation={[{ recu, nouvelle: false }]}
        section="deja_vus"
      >
        {(fil) => <li>{fil().id}</li>}
      </GroupeFils>
    ));
    expect(
      vue
        .getAllByRole("listitem")
        .map((li) => (li.querySelector("a") ? "Pli" : li.textContent)),
    ).toEqual(ordre);
    expect(vue.getByRole("link").textContent).toContain("Lu");
    expect(fils).toHaveLength(2);
  },
);

it("une lettre seule suffit pour remplir la section, même sans courrier IMAP", () => {
  const vue = render(() => (
    <GroupeFils
      fils={[]}
      presentation={[{ recu: 110, nouvelle: true }]}
      section="nouveaux"
    >
      {() => null}
    </GroupeFils>
  ));
  expect(vue.getByRole("link").textContent).toContain("Non lu");
  expect(vue.getByRole("link").getAttribute("state")).toBe(
    JSON.stringify({
      retour: window.location.pathname + window.location.search,
    }),
  );
  expect(vue.container.querySelector("p")).toBeNull();
});

function ouvrir(nouvelle?: boolean) {
  naviguer.mockClear();
  const actualiser = vi.fn();
  const acces = {
    ...recyclage,
    lirePresentation: vi.fn(async () => {}),
    classerPresentation: vi.fn(async () => 100),
  };
  const confirmer = vi.fn();
  const vue = render(() => (
    <ConfirmerGeste value={() => confirmer}>
      <PresentationRecyclage
        acces={acces}
        lettre={nouvelle === undefined ? undefined : { nouvelle, recu: 100 }}
        adresse="alice@recette.test"
        actualiser={actualiser}
      />
    </ConfirmerGeste>
  ));
  return { vue, actualiser, acces, confirmer };
}

it("signale la lecture de la lettre nouvelle et affiche la date et son destinataire", async () => {
  const { vue, actualiser, acces } = ouvrir(true);
  await waitFor(() =>
    expect(actualiser).toHaveBeenCalledWith({ nouvelle: false, recu: 100 }),
  );
  expect(acces.lirePresentation).toHaveBeenCalledOnce();
  expect(vue.container.querySelector("time")?.dateTime).toBe(
    "1970-01-01T00:01:40.000Z",
  );
  expect(vue.getByRole("article").textContent).toContain("alice@recette.test");
  expect(naviguer).not.toHaveBeenCalled();
});

it.each([
  [false, "Retirer de Réception", "retirer", undefined],
  [false, "Marquer comme non lu", "non_lue", { nouvelle: true, recu: 100 }],
  [
    undefined,
    "Remettre en Réception",
    "remettre",
    { nouvelle: false, recu: 100 },
  ],
] as const)(
  "classe la lettre sans rejouer la lecture (%s, %s)",
  async (nouvelle, name, action, attendu) => {
    const { vue, actualiser, acces, confirmer } = ouvrir(nouvelle);
    const bouton = await vue.findByRole("button", { name });
    expect(vue.queryByRole("alert")).toBeNull();
    expect(bouton.hasAttribute("disabled")).toBe(false);
    expect(vue.container.querySelector("time") !== null).toBe(
      nouvelle !== undefined,
    );
    fireEvent.click(bouton);
    await waitFor(() =>
      expect(naviguer).toHaveBeenCalledWith("/reception", { replace: true }),
    );
    expect(actualiser).toHaveBeenCalledWith(attendu);
    const avis = {
      non_lue: "messageUnread",
      remettre: "messageRestored",
      retirer: "messageRemoved",
    };
    expect(confirmer.mock.calls).toEqual([[{ avis: avis[action] }]]);
    expect(acces.lirePresentation).not.toHaveBeenCalled();
    expect(acces.classerPresentation).toHaveBeenCalledWith(action);
  },
);

it("laisse la lettre affichée en cas d’échec et permet de réessayer", async () => {
  const { vue, acces, actualiser } = ouvrir(false);
  acces.classerPresentation.mockRejectedValueOnce(new Error("hors ligne"));
  const bouton = await vue.findByRole("button", {
    name: "Retirer de Réception",
  });
  fireEvent.click(bouton);
  await vue.findByRole("alert");
  expect(actualiser).not.toHaveBeenCalled();
  expect(naviguer).not.toHaveBeenCalled();
  fireEvent.click(bouton);
  await waitFor(() => expect(actualiser).toHaveBeenCalledWith(undefined));
  expect(vue.queryByRole("alert")).toBeNull();
});

it("bloque les commandes pendant le classement et les rend après confirmation", async () => {
  const { vue, acces, actualiser } = ouvrir(false);
  const attente = reponseRetenue<number>();
  acces.classerPresentation.mockReturnValueOnce(attente.promise);
  const bouton = (await vue.findByRole("button", {
    name: "Marquer comme non lu",
  })) as HTMLButtonElement;
  expect(bouton.disabled).toBe(false);
  expect(vue.queryByRole("alert")).toBeNull();
  fireEvent.click(bouton);
  await waitFor(() => expect(bouton.disabled).toBe(true));
  expect(actualiser).not.toHaveBeenCalled();
  attente.resolve(100);
  await waitFor(() => expect(bouton.disabled).toBe(false));
  expect(actualiser).toHaveBeenCalledWith({ nouvelle: true, recu: 100 });
});

it("regroupe les fils du même correspondant seulement au sein de chaque boîte", () => {
  const base = {
    date: 500,
    non_lu: true,
    groupe: "lea@recette.test",
    compte: 1,
  };
  const vue = render(() => (
    <GroupeFils
      section="nouveaux"
      fils={[
        {
          ...base,
          id: "un",
          expediteur: { nom: "Léa", adresse: "lea@recette.test" },
        },
        { ...base, id: "sans", groupe: undefined },
        { ...base, id: "deux", compte: 2 },
        { ...base, id: "trois" },
        { ...base, id: "cinq", groupe: "autre@recette.test" },
        { ...base, id: "six", groupe: "autre@recette.test" },
        { ...base, id: "sept", groupe: "autre@recette.test" },
      ]}
    >
      {(fil) => <li>{fil().id}</li>}
    </GroupeFils>
  ));
  const groupe = vue.getByText("2 fils").closest("details");
  expect(vue.getByText("autre@recette.test")).toBeTruthy();
  expect(groupe?.open).toBe(false);
  fireEvent.click(vue.getByText("Léa"));
  expect(groupe?.open).toBe(true);
  expect(groupe?.querySelector("ul")?.textContent).toBe("untrois");
  expect(vue.getByText("deux").closest("details")).toBeNull();
  expect(vue.getByText("sans").closest("details")).toBeNull();
});

it("ne remplace pas un instant de lecture à zéro par la date de réception", () => {
  const vue = render(() => (
    <GroupeFils
      fils={[{ id: "un", date: 100, non_lu: false }]}
      presentation={[{ sujet: "tri", recu: 110, lecture: 0, nouvelle: false }]}
      section="deja_vus"
    >
      {(fil) => <li>{fil().id}</li>}
    </GroupeFils>
  ));
  expect(vue.getAllByRole("listitem")[0].textContent).toBe("un");
});

it("classe les conseils sans mélanger les sections, même à date égale", () => {
  const presentation = [
    { sujet: "bienvenue", recu: 70, nouvelle: false, lecture: 120 },
    { sujet: "tri", recu: 110, nouvelle: true },
    { sujet: "suivi", recu: 110, nouvelle: true },
    { recu: 115, nouvelle: true },
  ] as const;
  const vue = render(() => (
    <>
      <GroupeFils
        fils={[{ id: "un", date: 110, non_lu: true }]}
        presentation={[...presentation]}
        section="nouveaux"
      >
        {(fil) => <li>{fil().id}</li>}
      </GroupeFils>
      <GroupeFils
        fils={[{ id: "deux", date: 119, non_lu: false }]}
        presentation={[...presentation]}
        section="deja_vus"
      >
        {(fil) => <li>{fil().id}</li>}
      </GroupeFils>
    </>
  ));
  expect(
    vue
      .getAllByRole("list")
      .map((ul) =>
        Array.from(ul.children).map(
          (li) => li.querySelector("a")?.getAttribute("href") ?? li.textContent,
        ),
      ),
  ).toEqual([
    ["/recyclage/presentation", "/conseils/tri", "/conseils/suivi", "un"],
    ["/conseils/bienvenue", "deux"],
  ]);
  expect(
    vue.getByRole("link", { name: /Premiers pas dans Pli/ }).textContent,
  ).toContain("Lu");
  expect(
    vue.getByRole("link", { name: /Réception, Flux ou Justificatifs/ })
      .textContent,
  ).toContain("Non lu");
});
