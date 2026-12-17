import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { formateur } from "../i18n/dates";
import type { AccesRemontees, Remontee } from "../sync/remontees";
import PageRemontees, {
  creerRemonteesDeTete,
  SectionRemontees,
} from "./Remontees";

const lettre = (id: string, fil?: string): Remontee => ({
  id,
  objet: `Devis ${id}`,
  destinataires: ["zoe@exemple.test", "noa@exemple.test"],
  envoye_le: 1_800_000_000,
  remonte_le: 1_800_086_400,
  ...(fil && { fil }),
});

function acces(a_venir: Remontee[], remontees: Remontee[]) {
  return {
    lire: vi.fn(async () => ({ a_venir, remontees })),
    retirer: vi.fn(async () => {}),
  } satisfies AccesRemontees;
}

// Date d’une remontée telle que la page l’écrit, dans la langue et le fuseau du test.
const ecrite = (remonte_le: number) =>
  formateur({ dateStyle: "medium", timeStyle: "short" })().format(
    remonte_le * 1000,
  );
const dates = (vue: { container: HTMLElement }) =>
  Array.from(vue.container.querySelectorAll("time"), (d) => d.textContent);

/** La section telle que la boîte l’affiche, avec ses fils remontés à lire. */
function section(a: AccesRemontees) {
  const tete = creerRemonteesDeTete(a);
  return render(() => <SectionRemontees remontees={tete} />);
}

it("montre en tête de la Réception les fils remontés, et en retire un", async () => {
  const a = acces([lettre("a")], [lettre("b", "1/id/b"), lettre("c")]);
  const vue = section(a);
  await vue.findByRole("heading", { name: "Remontés", level: 2 });
  // Un fil connu s’ouvre depuis son objet ; une lettre à venir ne paraît pas ici.
  expect(vue.getByRole("link", { name: "Devis b" }).getAttribute("href")).toBe(
    "/fil/1%2Fid%2Fb",
  );
  expect(vue.queryByText("Devis a")).toBeNull();
  expect(vue.getByText("Devis c").closest("a")).toBeNull();
  expect(vue.getAllByText("À zoe@exemple.test, noa@exemple.test")).toHaveLength(
    2,
  );
  expect(dates(vue)).toEqual([ecrite(1_800_086_400), ecrite(1_800_086_400)]);
  fireEvent.click(vue.getAllByRole("button", { name: "Retirer" })[0]);
  await waitFor(() => expect(vue.queryByText("Devis b")).toBeNull());
  expect(a.retirer).toHaveBeenCalledWith("b");
});

it("ne montre rien sans fil remonté, ni quand la lecture échoue", async () => {
  const vide = acces([lettre("a")], []);
  const vue = section(vide);
  await waitFor(() => expect(vide.lire).toHaveBeenCalled());
  expect(vue.container.textContent).toBe("");
  const enPanne = {
    lire: vi.fn(async () => {
      throw new Error("panne");
    }),
    retirer: vi.fn(),
  };
  const autre = section(enPanne);
  await waitFor(() => expect(enPanne.lire).toHaveBeenCalled());
  expect(autre.container.textContent).toBe("");
});

it("ne montre rien devant une réponse sans liste", async () => {
  const etrange = {
    lire: vi.fn(async () => ({}) as never),
    retirer: vi.fn(),
  };
  const vue = section(etrange);
  await waitFor(() => expect(etrange.lire).toHaveBeenCalled());
  expect(vue.container.textContent).toBe("");
});

it("relit la section quand un retrait échoue", async () => {
  const a = acces([], [lettre("b")]);
  a.retirer.mockRejectedValueOnce(new Error("panne"));
  const vue = section(a);
  fireEvent.click(await vue.findByRole("button", { name: "Retirer" }));
  await waitFor(() => expect(a.lire).toHaveBeenCalledTimes(2));
  await vue.findByText("Devis b");
});

it("ne redemande pas les fils remontés quand la section reparaît", async () => {
  const a = acces([], [lettre("b")]);
  const tete = creerRemonteesDeTete(a);
  const premiere = render(() => <SectionRemontees remontees={tete} />);
  await premiere.findByText("Devis b");
  premiere.unmount();
  // Revenir d’un fil à la liste affiche de nouveau la section, sans requête.
  const retour = render(() => <SectionRemontees remontees={tete} />);
  await retour.findByText("Devis b");
  expect(a.lire).toHaveBeenCalledTimes(1);
  // Au retour sur l’onglet, la boîte relit la section déjà lue.
  tete.relire();
  await waitFor(() => expect(a.lire).toHaveBeenCalledTimes(2));
});

it("liste les lettres qui vont remonter et en annule une", async () => {
  const a = acces([lettre("a"), lettre("d")], [lettre("b")]);
  const vue = render(() => <PageRemontees acces={a} />);
  await vue.findByRole("heading", { name: "Va remonter", level: 1 });
  await vue.findByText("Devis a");
  expect(vue.queryByText("Devis b")).toBeNull();
  expect(vue.getAllByText(/^Remontera le/)).toHaveLength(2);
  expect(dates(vue)).toEqual([ecrite(1_800_086_400), ecrite(1_800_086_400)]);
  // Lue, la liste ne signale aucune panne.
  expect(vue.queryByRole("alert")).toBeNull();
  a.lire.mockResolvedValueOnce({ a_venir: [lettre("d")], remontees: [] });
  fireEvent.click(
    vue.getAllByRole("button", { name: "Annuler la remontée" })[0],
  );
  await waitFor(() => expect(vue.queryByText("Devis a")).toBeNull());
  expect(a.retirer).toHaveBeenCalledWith("a");
});

it("ne signale aucune panne tant que la liste se lit", async () => {
  const lente = {
    lire: vi.fn(() => new Promise<never>(() => {})),
    retirer: vi.fn(),
  };
  const vue = render(() => <PageRemontees acces={lente} />);
  await vue.findByRole("heading", { name: "Va remonter", level: 1 });
  expect(vue.queryByRole("alert")).toBeNull();
});

it("dit qu’aucune lettre ne doit remonter, ou que la liste est indisponible", async () => {
  const vide = acces([], [lettre("b")]);
  const vue = render(() => <PageRemontees acces={vide} />);
  await vue.findByText("Aucune lettre ne doit remonter.");
  const enPanne = {
    lire: vi.fn(async () => {
      throw new Error("panne");
    }),
    retirer: vi.fn(),
  };
  const autre = render(() => <PageRemontees acces={enPanne} />);
  expect((await autre.findByRole("alert")).textContent).toBe(
    "Les remontées sont indisponibles. Réessayez dans un instant.",
  );
});
