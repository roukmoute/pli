import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { creerLectures, type Entete } from "../sync/lecture";
import { BandeauProtection, Insigne } from "./Protection";

const message: Entete = {
  id: "1",
  objet: "Invitation",
  nom: "Léa",
  adresse: "lea@recette.test",
  destinataires: {},
  date: 1,
  non_lu: true,
};

function courrier(url: string) {
  return {
    etat: "disponible" as const,
    contenu: {
      html: '<img src="cid:pli-0">',
      images: [{ type: "distante" as const, url }],
      pieces: [],
    },
  };
}

it("suit le contenu du fil sans ouvrir les messages, même quand les corps arrivent après le titre", async () => {
  const cache = creerLectures(() => {});
  const messages = [
    message,
    { ...message, id: "2", nom: null },
    { ...message, id: "3", nom: null, adresse: null },
    { ...message, id: "4" },
  ];
  cache.corps("4").recevoir({ etat: "indisponible" });
  const vue = render(() => (
    <>
      <BandeauProtection cache={cache} messages={messages} />
      <Insigne cache={cache} id="1" />
      <Insigne cache={cache} id="2" />
    </>
  ));
  expect(cache.corps.connu("1")).toBeUndefined();
  expect(vue.queryByRole("button")).toBeNull();
  cache.corps("2").recevoir(courrier("https://images.test/logo"));
  cache.corps("1").recevoir(courrier("https://spgo.io/q/fictif"));
  cache.corps("3").recevoir(courrier("https://img.test/pixel.gif"));
  const bouton = await vue.findByRole("button", {
    name: /Traceur espion bloqué dans ce fil/,
  });
  expect(bouton.textContent).toContain("?");
  expect(bouton.getAttribute("aria-expanded")).toBe("false");
  expect(vue.getAllByTitle("Traceur bloqué dans ce message")).toHaveLength(1);
  const detail = document.getElementById(
    bouton.getAttribute("aria-controls") ?? "",
  );
  if (!detail) throw Error("Panneau d’explication manquant");
  expect(detail.hidden).toBe(true);
  fireEvent.click(bouton);
  await waitFor(() => expect(detail.hidden).toBe(false));
  expect(detail.textContent).toContain("Léa · SparkPost");
  expect(detail.textContent).toContain(
    "Expéditeur inconnu · Service non identifié",
  );
  expect(detail.textContent).not.toContain("lea@");
  expect(detail.textContent).not.toContain("fictif");
  expect(bouton.textContent).toContain("×");
  fireEvent.pointerDown(detail);
  const focus = vi.spyOn(bouton, "focus");
  const raccourci = vi.fn();
  detail.addEventListener("keydown", raccourci);
  fireEvent.keyDown(detail, { key: "Enter" });
  expect(raccourci).toHaveBeenCalledTimes(1);
  expect(focus).not.toHaveBeenCalled();
  expect(bouton.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(detail, { key: "Escape" });
  await waitFor(() => expect(detail.hidden).toBe(true));
  expect(document.activeElement).toBe(bouton);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(raccourci).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(detail, { key: "Escape" });
  expect(raccourci).toHaveBeenCalledTimes(2);
  focus.mockRestore();
  fireEvent.click(bouton);
  await waitFor(() => expect(detail.hidden).toBe(false));
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(detail.hidden).toBe(true));
  fireEvent.click(bouton);
  await waitFor(() => expect(detail.hidden).toBe(false));
  fireEvent.click(bouton);
  await waitFor(() => expect(detail.hidden).toBe(true));
  cache.corps.oublier("1");
  cache.corps.oublier("3");
  await waitFor(() => expect(vue.queryByRole("button")).toBeNull());
  expect(vue.queryByTitle("Traceur bloqué dans ce message")).toBeNull();
});

it("donne l’adresse en l’absence de nom et réunit les prestataires sans doublons", async () => {
  const cache = creerLectures(() => {});
  const lettre = courrier("https://spgo.io/q/premier");
  lettre.contenu.html += '<img src="cid:pli-1"><img src="cid:pli-0">';
  lettre.contenu.images.push({
    type: "distante",
    url: "https://mailchimp.com/open.gif",
  });
  cache.corps("1").recevoir(lettre);
  const vue = render(() => (
    <BandeauProtection cache={cache} messages={[{ ...message, nom: null }]} />
  ));
  fireEvent.click(vue.getByRole("button"));
  await waitFor(() =>
    expect(vue.container.textContent).toContain(
      "lea@recette.test · SparkPost, Mailchimp",
    ),
  );
});
