import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { fil } from "../../tests/fils";
import type { ApercuReponses } from "../sync/vues";
import { PileBas } from "./PileBas";

const fiches = [
  { ...fil("a/b", 2), compte: 1 },
  { ...fil("b", 1), compte: 2 },
];

it("retire la pile vide et ouvre la première carte dans sa boîte au clavier", async () => {
  const [apercu, set] = createSignal<ApercuReponses>();
  const vue = render(() => (
    <PileBas apercu={apercu()} retour="/reception/boite" />
  ));
  expect(vue.queryByRole("complementary")).toBeNull();
  set({ fils: fiches, total: 2 });
  const bouton = await vue.findByRole("button", {
    name: "Répondre plus tard 2",
  });
  expect(bouton.getAttribute("aria-expanded")).toBe("false");
  expect(bouton.textContent).toContain("Lettre a/b");
  expect(bouton.textContent).toContain("Noa");
  expect(vue.queryByText("2")).toBeNull();
  fireEvent.click(bouton);
  const premier = await vue.findByRole("link", { name: "Lettre a/b" });
  expect(premier.getAttribute("href")).toBe("/fil/a%2Fb");
  expect(JSON.parse(premier.getAttribute("state") ?? "null")).toEqual({
    retour: "/reception/boite",
    origine: "repondre_plus_tard",
  });
  expect(
    vue.getByRole("link", { name: "Ouvrir la pile" }).getAttribute("href"),
  ).toBe("/repondre-plus-tard");
  expect(bouton.getAttribute("aria-expanded")).toBe("true");
  premier.focus();
  fireEvent.keyDown(premier, { key: "Tab" });
  flush();
  expect(bouton.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(premier, { key: "Escape" });
  await waitFor(() => expect(vue.queryByRole("link")).toBeNull());
  expect(document.activeElement).toBe(bouton);
  set(undefined);
  await waitFor(() => expect(vue.queryByRole("complementary")).toBeNull());
});

it("déploie au survol, au toucher et par clic, ferme en dehors et conserve les boîtes", async () => {
  const ouvrir = vi.fn();
  const vue = render(() => (
    <PileBas apercu={{ fils: fiches, total: 7 }} ouvrir={ouvrir} />
  ));
  const bouton = vue.getByRole("button", { name: "Répondre plus tard 7" });
  const zone = bouton.parentElement as HTMLElement;
  expect(vue.getByText("7")).toBeTruthy();
  const pointer = (type: string, pointerType: string) =>
    fireEvent(zone, Object.assign(new Event(type), { pointerType }));
  const ouvert = (etat: boolean) =>
    waitFor(() =>
      expect(bouton.getAttribute("aria-expanded")).toBe(String(etat)),
    );
  pointer("pointerenter", "touch");
  flush();
  await ouvert(false);
  pointer("pointerenter", "mouse");
  await ouvert(true);
  pointer("pointerleave", "touch");
  flush();
  await ouvert(true);
  const deux = vue.getByRole("button", { name: /Lettre b/ });
  fireEvent.pointerDown(deux);
  flush();
  await ouvert(true);
  fireEvent.click(deux);
  expect(ouvrir).toHaveBeenCalledWith(2, "/fil/b");
  pointer("pointerleave", "mouse");
  await ouvert(false);
  fireEvent.click(bouton);
  await ouvert(true);
  fireEvent.pointerDown(document.body);
  await ouvert(false);
  fireEvent.click(bouton);
  await ouvert(true);
  fireEvent.click(bouton);
  await ouvert(false);
});
