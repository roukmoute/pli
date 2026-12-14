import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import type { BoiteReception } from "../sync/reception-unifiee";
import {
  EtiquetteBoite,
  ReglageEtiquettes,
  reperesDesBoites,
} from "./Etiquettes";

const a = {
  id: 1,
  adresse: "contact@un.test",
  etiquette: { nom: "Équipe", couleur: 0 },
  total: 0,
  revision: 0,
  en_attente: 0,
};
const b = {
  ...a,
  id: 2,
  adresse: "contact@deux.test",
  etiquette: { nom: "Pro", couleur: 1 },
};
afterEach(() => vi.unstubAllGlobals());

it("distingue les noms identiques par l’adresse y compris avec deux graphies du même accent", () => {
  const c = {
    ...b,
    id: 3,
    adresse: "accueil@trois.test",
    etiquette: { nom: "E\u0301QUIPE", couleur: 0 },
  };
  const reperes = reperesDesBoites([a, b, c]);
  expect([...reperes].sort(([x], [y]) => x - y)).toEqual([
    [a.id, { nom: a.adresse, adresse: a.adresse, couleur: 0 }],
    [b.id, { nom: "Pro", adresse: b.adresse, couleur: 1 }],
    [c.id, { nom: c.adresse, adresse: c.adresse, couleur: 0 }],
  ]);
});

it("laisse l’adresse entière revenir à la ligne quand le nom est ambigu", () => {
  const vue = render(() => (
    <>
      <EtiquetteBoite
        boite={{ nom: a.adresse, adresse: a.adresse, couleur: 0 }}
      />
      <EtiquetteBoite boite={{ nom: "Pro", adresse: b.adresse, couleur: 1 }} />
    </>
  ));
  expect(vue.getByTitle(a.adresse).hasAttribute("data-adresse")).toBe(true);
  expect(vue.getByTitle(b.adresse).hasAttribute("data-adresse")).toBe(false);
});

function monter() {
  const [boites, remplir] = createSignal<BoiteReception[]>([a, b]);
  const actualiser = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const v = render(() => (
    <ReglageEtiquettes boites={boites()} actualiser={actualiser} />
  ));
  const bouton = v.getByRole("button", { name: "Étiquettes des boîtes" });
  const boite = () =>
    v.getByRole<HTMLSelectElement>("combobox", { name: "Boîte aux lettres" });
  const nom = () =>
    v.getByRole<HTMLInputElement>("textbox", { name: "Nom de l’étiquette" });
  const radio = (name: string) =>
    v.getByRole<HTMLInputElement>("radio", { name });
  return { v, remplir, actualiser, bouton, boite, nom, radio };
}

it("referme l’éditeur des étiquettes par Échap et rend le focus au bouton", async () => {
  const { v, bouton, nom, actualiser } = monter();
  fireEvent.click(bouton);
  await waitFor(() =>
    expect(bouton.getAttribute("aria-expanded")).toBe("true"),
  );
  v.getByRole("region", { name: "Étiquettes des boîtes" });
  const champ = await waitFor(nom);
  champ.focus();
  expect(fireEvent.keyDown(champ, { key: "a" })).toBe(true);
  expect(fireEvent.keyDown(champ, { key: "Escape" })).toBe(false);
  await waitFor(() =>
    expect(bouton.getAttribute("aria-expanded")).toBe("false"),
  );
  expect(document.activeElement).toBe(bouton);
  expect(actualiser).not.toHaveBeenCalled();
});

it("associe le nom et la nuance à la boîte choisie et conserve la saisie pendant un rafraîchissement", async () => {
  const reponse = reponseRetenue();
  const fetch = vi.fn().mockReturnValue(reponse.promise);
  vi.stubGlobal("fetch", fetch);
  const { v, bouton, boite, nom, radio, actualiser, remplir } = monter();
  expect(bouton.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(bouton);
  flush();
  expect(bouton.getAttribute("aria-expanded")).toBe("true");
  expect(boite().value).toBe("1");
  expect(nom().value).toBe("Équipe");
  expect(radio("Bleu").checked).toBe(true);
  fireEvent.change(boite(), { target: { value: "2" } });
  flush();
  expect(nom().value).toBe("Pro");
  expect(radio("Ambre").checked).toBe(true);
  fireEvent.input(nom(), { target: { value: "  Atelier  " } });
  fireEvent.click(radio("Turquoise"));
  remplir([{ ...b, revision: 8 }, { ...a }]);
  await waitFor(() => expect(boite().value).toBe("2"));
  expect(nom().value).toBe("  Atelier  ");
  expect(radio("Turquoise").checked).toBe(true);
  const form = v.getByRole("form");
  fireEvent.submit(form);
  flush();
  expect(fetch).toHaveBeenCalledWith(
    "/api/v1/accounts/2/etiquette",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ nom: "Atelier", couleur: 5 }),
    }),
  );
  expect((form.querySelector("fieldset") as HTMLFieldSetElement).disabled).toBe(
    true,
  );
  fireEvent.submit(form);
  flush();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(actualiser).not.toHaveBeenCalled();
  reponse.resolve(Response.json({ nom: "Atelier", couleur: 5 }));
  await waitFor(() => expect(v.queryByRole("form")).toBeNull());
  expect(actualiser).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(bouton);
});

it("permet de corriger un nom vide et de réessayer après une erreur du serveur ou du réseau", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { code: "etiquette_invalide", message: "Nom trop long." },
        { status: 400 },
      ),
    )
    .mockRejectedValueOnce(new Error("coupure"));
  vi.stubGlobal("fetch", fetch);
  const { v, bouton, boite, nom, actualiser, remplir } = monter();
  fireEvent.click(bouton);
  flush();
  fireEvent.input(nom(), { target: { value: "  " } });
  fireEvent.submit(v.getByRole("form"));
  await v.findByText("Saisissez un nom pour cette boîte.");
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(boite(), { target: { value: "2" } });
  flush();
  expect(v.queryByRole("alert")).toBeNull();
  fireEvent.submit(v.getByRole("form"));
  await v.findByText("Nom trop long.");
  fireEvent.submit(v.getByRole("form"));
  await v.findByText("Enregistrement impossible. Réessayez.");
  expect(nom().value).toBe("Pro");
  expect(actualiser).not.toHaveBeenCalled();
  remplir([a]);
  await waitFor(() => expect(boite().value).toBe("1"));
  expect(nom().value).toBe("Équipe");
  fireEvent.click(v.getByRole("button", { name: "Annuler" }));
  flush();
  expect(v.queryByRole("form")).toBeNull();
  fireEvent.click(bouton);
  flush();
  fireEvent.click(bouton);
  flush();
  expect(v.queryByRole("form")).toBeNull();
  remplir([]);
  flush();
  fireEvent.click(bouton);
  flush();
  expect(v.queryByRole("form")).toBeNull();
});

it("la confirmation d’un ancien formulaire garde le nouveau formulaire ouvert", async () => {
  const premiere = reponseRetenue();
  vi.stubGlobal("fetch", vi.fn().mockReturnValue(premiere.promise));
  const { v, bouton, nom, actualiser } = monter();
  fireEvent.click(bouton);
  flush();
  fireEvent.submit(v.getByRole("form"));
  fireEvent.click(bouton);
  flush();
  fireEvent.click(bouton);
  flush();
  fireEvent.input(nom(), { target: { value: "Autre saisie" } });
  premiere.resolve(Response.json({}));
  await waitFor(() => expect(actualiser).toHaveBeenCalledOnce());
  expect(nom().value).toBe("Autre saisie");
});
